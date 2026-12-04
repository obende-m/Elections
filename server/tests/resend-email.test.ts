/**
 * Email distribution through Resend (D-027): the platform account and organisations' own accounts,
 * daily limits, delivery webhooks, and credential secrecy. Resend is replaced by a local fake HTTP server
 * (RESEND_API_URL, honoured only in tests) so every request can be inspected. Synthetic data only.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, makeVoter, uniq, E, type Api } from './helpers';
import { drainDistributionQueue } from '../src/modules/distribution/distribution.worker';
import { resetResendStateForTests, verifyResendWebhook } from '../src/lib/messaging/resend';
import { formatSender } from '../src/lib/messaging';
import { openSecret, sealSecret, secretHint } from '../src/lib/secretBox';
import { invalidateEmailRoute } from '../src/lib/messaging/routing';

let server: Server;
let api: Api;
let fake: Server;

interface Seen { headers: http.IncomingHttpHeaders; body: { from: string; to: string[]; subject: string; text: string; reply_to?: string } }
const seen: Seen[] = [];
/** Responses to give next (status, body); when empty, success with a new id. */
const script: { status: number; body: unknown; headers?: Record<string, string> }[] = [];

const PLATFORM_KEY = 're_platform_key_1234567890';
const ORG_KEY = 're_org_own_key_abcdefghij';
const PLATFORM_WEBHOOK = `whsec_${Buffer.from('platform-webhook-secret-bytes!!').toString('base64')}`;
const ORG_WEBHOOK = `whsec_${Buffer.from('organisation-webhook-secret-xyz').toString('base64')}`;
const saved: Record<string, string | undefined> = {};

before(async () => {
  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ headers: req.headers, body: JSON.parse(raw) });
      const next = script.shift() ?? { status: 200, body: { id: `em_${crypto.randomUUID()}` } };
      res.writeHead(next.status, { 'Content-Type': 'application/json', ...(next.headers ?? {}) });
      res.end(JSON.stringify(next.body));
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
  for (const k of ['EMAIL_PROVIDER', 'RESEND_API_KEY', 'EMAIL_FROM', 'RESEND_API_URL', 'RESEND_DAILY_LIMIT', 'RESEND_ACCOUNT_EMAIL_RESERVE', 'RESEND_WEBHOOK_SECRET', 'PUBLIC_SERVER_URL']) saved[k] = process.env[k];
  Object.assign(process.env, {
    EMAIL_PROVIDER: 'resend',
    RESEND_API_KEY: PLATFORM_KEY,
    EMAIL_FROM: 'Elections <votes@platform.test>',
    RESEND_API_URL: `http://127.0.0.1:${(fake.address() as AddressInfo).port}`,
    RESEND_WEBHOOK_SECRET: PLATFORM_WEBHOOK,
    PUBLIC_SERVER_URL: 'https://api.platform.test',
  });
  delete process.env.RESEND_DAILY_LIMIT;
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
});

after(async () => {
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  server.close();
  fake.close();
  await prisma.$disconnect();
});

beforeEach(() => {
  seen.length = 0;
  script.length = 0;
  resetResendStateForTests();
  delete process.env.RESEND_DAILY_LIMIT;
  delete process.env.RESEND_ACCOUNT_EMAIL_RESERVE;
});

async function orgWithVoters(n: number, name = `Org ${uniq('o')}`) {
  const org = await makeOrg({ name });
  await prisma.organization.update({ where: { id: org.id }, data: { contactEmail: 'office@org.test' } });
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const { election } = await makeElection(org.id, { status: 'ACTIVE' });
  const voters = [];
  for (let i = 0; i < n; i++) {
    const v = await makeVoter(election);
    voters.push(await prisma.voter.update({ where: { id: v.id }, data: { email: `${uniq('voter')}@example.test`, phone: null } }));
  }
  invalidateEmailRoute(org.id);
  return { org, owner, election, voters };
}

const sendEmailCampaign = (election: { id: string; organizationId: string }, token: string) =>
  api(`${E(election)}/distribution/campaigns`, { method: 'POST', token, body: { audience: 'NOT_SENT', channels: ['EMAIL'] } });

function sign(secret: string, body: string, ts = Math.floor(Date.now() / 1000), id = `msg_${uniq('w')}`) {
  const key = Buffer.from(secret.slice(6), 'base64');
  const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
  return { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': `v1,${sig}` };
}

// ---- Units -------------------------------------------------------------------------------------------

test('webhook signatures are verified exactly as Svix documents', () => {
  const body = Buffer.from('{"type":"email.delivered","data":{"email_id":"x"}}');
  const h = sign(PLATFORM_WEBHOOK, body.toString());
  const headers = { id: h['svix-id'], timestamp: h['svix-timestamp'], signature: h['svix-signature'] };
  assert.equal(verifyResendWebhook(PLATFORM_WEBHOOK, headers, body), true);
  assert.equal(verifyResendWebhook(PLATFORM_WEBHOOK, { ...headers, signature: `v1,AAAA ${headers.signature}` }, body), true, 'any listed signature may match');
  assert.equal(verifyResendWebhook(PLATFORM_WEBHOOK, headers, Buffer.from(body.toString().replace('delivered', 'bounced'))), false, 'tampered body');
  assert.equal(verifyResendWebhook(ORG_WEBHOOK, headers, body), false, 'other secret');
  assert.equal(verifyResendWebhook(PLATFORM_WEBHOOK, { ...headers, signature: headers.signature.replace('v1,', 'v2,') }, body), false, 'unknown version');
  const old = sign(PLATFORM_WEBHOOK, body.toString(), Math.floor(Date.now() / 1000) - 6 * 60);
  assert.equal(verifyResendWebhook(PLATFORM_WEBHOOK, { id: old['svix-id'], timestamp: old['svix-timestamp'], signature: old['svix-signature'] }, body), false, 'outside the 5-minute window');
});

test('sender names cannot inject headers; credentials are sealed per organisation', () => {
  assert.equal(formatSender('Hillside "School", <x@y>\r\nBcc: evil@z', 'votes@platform.test'), 'Hillside School x y Bcc evil z <votes@platform.test>');
  assert.equal(formatSender('  ', 'votes@platform.test'), 'votes@platform.test');
  const sealed = sealSecret(ORG_KEY, 'org-a');
  assert.ok(!sealed.includes(ORG_KEY));
  assert.equal(openSecret(sealed, 'org-a'), ORG_KEY);
  assert.equal(openSecret(sealed, 'org-b'), null, 'a ciphertext copied to another organisation does not open');
  assert.equal(secretHint(ORG_KEY), 're_…ghij');
});

// ---- Sending -----------------------------------------------------------------------------------------

test('platform email: sent as the organisation, replies go to it, with the headers Resend requires', async () => {
  const { owner, election } = await orgWithVoters(2, 'Hillside School');
  assert.equal((await sendEmailCampaign(election, owner.token)).status, 201);
  await drainDistributionQueue();
  assert.equal(seen.length, 2);
  for (const r of seen) {
    assert.equal(r.headers.authorization, `Bearer ${PLATFORM_KEY}`);
    assert.match(String(r.headers['user-agent']), /^election-platform\//, 'Resend refuses requests without a User-Agent');
    assert.match(String(r.headers['idempotency-key']), /^voting-link-[0-9a-f-]+-EMAIL$/);
    assert.equal(r.body.from, 'Hillside School <votes@platform.test>');
    assert.equal(r.body.reply_to, 'office@org.test', 'defaults to the organisation contact address');
    assert.match(r.body.text, /\/vote\//);
  }
  assert.notEqual(seen[0].headers['idempotency-key'], seen[1].headers['idempotency-key']);
  const logs = await prisma.messageLog.findMany({ where: { electionId: election.id } });
  assert.ok(logs.every((l) => l.provider === 'resend' && l.providerSid?.startsWith('em_')));
});

test('an organisation’s own Resend account: its key and address, never shown back, never in the audit trail', async () => {
  const { org, owner, election } = await orgWithVoters(1, 'Saint Mark Parish');
  const put = (body: unknown, token = owner.token) => api(`/orgs/${org.id}/email-settings`, { method: 'PUT', token, body });

  assert.equal((await put({ mode: 'OWN_RESEND', fromAddress: 'elections@stmark.test' })).status, 400, 'a key is required');
  assert.equal((await put({ mode: 'OWN_RESEND', fromAddress: 'elections@stmark.test', apiKey: 'sk_not_resend' })).status, 400);
  const officer = await makeMember(org.id, 'ELECTION_OFFICER');
  assert.equal((await put({ mode: 'OWN_RESEND', fromAddress: 'elections@stmark.test', apiKey: ORG_KEY }, officer.token)).status, 403);

  const ok = await put({ mode: 'OWN_RESEND', fromAddress: 'Elections@StMark.test', apiKey: ORG_KEY, senderName: 'St Mark Elections', replyTo: 'secretary@stmark.test', webhookSecret: ORG_WEBHOOK, dailyLimit: 100 });
  assert.equal(ok.status, 200);
  const text = await ok.text();
  assert.ok(!text.includes(ORG_KEY) && !text.includes(ORG_WEBHOOK), 'never returned');
  const { settings } = JSON.parse(text) as { settings: Record<string, unknown> };
  assert.equal(settings.apiKeyHint, 're_…ghij');
  assert.equal(settings.fromAddress, 'elections@stmark.test');
  assert.equal(settings.webhookUrl, `https://api.platform.test/api/webhooks/resend/org/${org.id}`);
  const row = JSON.stringify(await prisma.organizationEmailSettings.findUnique({ where: { organizationId: org.id } }));
  const audit = JSON.stringify(await prisma.auditLog.findMany({ where: { organizationId: org.id } }));
  for (const t of [row, audit]) assert.ok(!t.includes(ORG_KEY) && !t.includes(ORG_WEBHOOK), 'not stored or audited readably');

  assert.equal((await sendEmailCampaign(election, owner.token)).status, 201);
  await drainDistributionQueue();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers.authorization, `Bearer ${ORG_KEY}`);
  assert.equal(seen[0].body.from, 'St Mark Elections <elections@stmark.test>');
  assert.equal(seen[0].body.reply_to, 'secretary@stmark.test');
  assert.equal((await prisma.messageLog.findFirstOrThrow({ where: { electionId: election.id } })).provider, 'resend-org');

  // Test email: through the same account, to the person asking; the key is not in the answer.
  const t = await api(`/orgs/${org.id}/email-settings/test`, { method: 'POST', token: owner.token });
  assert.equal(t.status, 200);
  assert.equal(((await t.json()) as { ok: boolean; sentTo: string }).sentTo, owner.user.email);
  assert.equal(seen.at(-1)!.headers.authorization, `Bearer ${ORG_KEY}`);
  assert.equal((await api(`/orgs/${org.id}/email-settings/test`, { method: 'POST', token: owner.token })).status, 429, 'cooldown');

  // Back to platform email: the organisation's credentials are deleted.
  assert.equal((await put({ mode: 'PLATFORM' })).status, 200);
  const after = await prisma.organizationEmailSettings.findUniqueOrThrow({ where: { organizationId: org.id } });
  assert.deepEqual([after.apiKeyCiphertext, after.webhookSecretCiphertext, after.fromAddress], [null, null, null]);
});

test('own account with a key that cannot be read: email is unavailable, never silently the platform’s', async () => {
  const { org, owner, election } = await orgWithVoters(1);
  await prisma.organizationEmailSettings.create({ data: { organizationId: org.id, mode: 'OWN_RESEND', fromAddress: 'x@org.test', apiKeyCiphertext: sealSecret(ORG_KEY, 'some-other-org') } });
  invalidateEmailRoute(org.id);
  const res = await sendEmailCampaign(election, owner.token);
  assert.equal(res.status, 409);
  assert.match(((await res.json()) as { message: string }).message, /Resend API key again/);
  assert.equal(seen.length, 0);
});

// ---- Limits ------------------------------------------------------------------------------------------

test('a known daily limit stops before it is reached: the rest wait, with no new links created', async () => {
  const { owner, election, voters } = await orgWithVoters(4);
  const start = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()));
  const already = await prisma.messageLog.count({ where: { provider: 'resend', channel: 'EMAIL', createdAt: { gte: start }, status: { not: 'failed' } } });
  process.env.RESEND_DAILY_LIMIT = String(already + 2 + 1);
  process.env.RESEND_ACCOUNT_EMAIL_RESERVE = '1';

  const preview = (await (await api(`${E(election)}/distribution/preview`, { method: 'POST', token: owner.token, body: { audience: 'NOT_SENT', channels: ['EMAIL'] } })).json()) as { email: { remainingToday: number } };
  assert.equal(preview.email.remainingToday, 2, 'the preview shows what is left today (after the reserve for sign-in emails)');

  assert.equal((await sendEmailCampaign(election, owner.token)).status, 201);
  await drainDistributionQueue();
  assert.equal(seen.length, 2, 'only the allowance was used');
  const waiting = await prisma.distributionRecipient.findMany({ where: { electionId: election.id, status: 'QUEUED' } });
  assert.equal(waiting.length, 2);
  for (const w of waiting) {
    assert.ok(w.notBefore && w.notBefore > new Date(), 'waits for the reset');
    assert.match(w.reason ?? '', /allowance/);
  }
  const untouched = await prisma.voter.findMany({ where: { id: { in: waiting.map((w) => w.voterId) } } });
  assert.ok(untouched.every((v) => v.votingStatus === 'NOT_ISSUED'), 'no link was created for voters who could not be emailed');
  assert.equal(await prisma.votingToken.count({ where: { voterId: { in: waiting.map((w) => w.voterId) } } }), 0);
  void voters;

  // Midnight UTC passes: today's sends become yesterday's, and the waiting voters become due.
  const yesterday = new Date(start.getTime() - 60 * 60 * 1000);
  await prisma.messageLog.updateMany({ where: { provider: 'resend', channel: 'EMAIL', createdAt: { gte: start } }, data: { createdAt: yesterday } });
  await prisma.distributionRecipient.updateMany({ where: { id: { in: waiting.map((w) => w.id) } }, data: { notBefore: new Date(Date.now() - 1000) } });
  await drainDistributionQueue();
  assert.equal(seen.length, 4);
  assert.equal(await prisma.distributionRecipient.count({ where: { electionId: election.id, status: 'SENT' } }), 4);
});

test('if Resend reports the daily quota exhausted mid-send, voters wait instead of failing, and the account pauses', async () => {
  const { owner, election } = await orgWithVoters(3);
  script.push({ status: 200, body: { id: `em_${crypto.randomUUID()}` } }, { status: 429, body: { name: 'daily_quota_exceeded', message: 'You have exceeded your daily email sending quota.' } });
  assert.equal((await sendEmailCampaign(election, owner.token)).status, 201);
  await drainDistributionQueue();
  assert.equal(seen.length, 2, 'no further requests once the account is known to be exhausted');
  const rows = await prisma.distributionRecipient.findMany({ where: { electionId: election.id } });
  assert.equal(rows.filter((r) => r.status === 'SENT').length, 1);
  assert.equal(rows.filter((r) => r.status === 'FAILED').length, 0, 'nobody failed');
  assert.equal(rows.filter((r) => r.status === 'QUEUED' && r.notBefore && r.notBefore > new Date()).length, 2);
  const channels = (await (await api(`${E(election)}/distribution/channels`, { token: owner.token })).json()) as { channels: { channel: string; pausedUntil: string | null }[] };
  assert.ok(channels.channels.find((c) => c.channel === 'EMAIL')?.pausedUntil, 'admins see the pause');
});

test('a rate-limit answer is retried with the same idempotency key', async () => {
  const { owner, election } = await orgWithVoters(1);
  script.push({ status: 429, body: { name: 'rate_limit_exceeded', message: 'Too many requests' }, headers: { 'retry-after': '1' } });
  await sendEmailCampaign(election, owner.token);
  await drainDistributionQueue();
  assert.equal(seen.length, 2);
  assert.equal(seen[0].headers['idempotency-key'], seen[1].headers['idempotency-key']);
  assert.equal(await prisma.distributionRecipient.count({ where: { electionId: election.id, status: 'SENT' } }), 1);
});

// ---- Delivery webhooks -------------------------------------------------------------------------------

test('delivery events: verified, forward-only, and a bounced email-only link is voided for a clean retry', async () => {
  const { owner, election } = await orgWithVoters(2);
  await sendEmailCampaign(election, owner.token);
  await drainDistributionQueue();
  const [a, b] = await prisma.messageLog.findMany({ where: { electionId: election.id }, orderBy: { createdAt: 'asc' } });
  const post = (body: object, secret = PLATFORM_WEBHOOK, path = '/webhooks/resend') => {
    const raw = JSON.stringify(body);
    return api(path, { method: 'POST', body, headers: sign(secret, raw) });
  };

  assert.equal((await api('/webhooks/resend', { method: 'POST', body: { type: 'email.delivered', data: { email_id: a.providerSid } } })).status, 401, 'unsigned');
  assert.equal((await post({ type: 'email.delivered', data: { email_id: a.providerSid } }, ORG_WEBHOOK)).status, 401, 'wrong secret');

  assert.equal((await post({ type: 'email.delivered', data: { email_id: a.providerSid } })).status, 204);
  assert.equal((await post({ type: 'email.sent', data: { email_id: a.providerSid } })).status, 204);
  assert.equal((await prisma.messageLog.findUniqueOrThrow({ where: { id: a.id } })).status, 'delivered', 'a late "sent" does not move it back');
  assert.ok((await prisma.distributionRecipient.findUniqueOrThrow({ where: { id: a.recipientId! } })).deliveredAt);

  assert.equal((await post({ type: 'email.bounced', data: { email_id: b.providerSid } })).status, 204);
  const recipient = await prisma.distributionRecipient.findUniqueOrThrow({ where: { id: b.recipientId! } });
  assert.equal(recipient.status, 'FAILED');
  assert.match(recipient.reason ?? '', /bounced/);
  assert.equal((await prisma.votingToken.findUniqueOrThrow({ where: { id: b.tokenId! } })).status, 'REVOKED', 'nobody received it, so it cannot be used');

  assert.equal((await post({ type: 'email.opened', data: { email_id: a.providerSid } })).status, 204, 'other events are acknowledged and ignored');
});

test('an organisation’s webhook only reaches its own messages', async () => {
  const one = await orgWithVoters(1);
  const two = await orgWithVoters(1);
  await prisma.organizationEmailSettings.create({ data: { organizationId: one.org.id, mode: 'OWN_RESEND', fromAddress: 'e@one.test', apiKeyCiphertext: sealSecret(ORG_KEY, one.org.id), webhookSecretCiphertext: sealSecret(ORG_WEBHOOK, one.org.id) } });
  invalidateEmailRoute(one.org.id);
  await sendEmailCampaign(one.election, one.owner.token);
  await sendEmailCampaign(two.election, two.owner.token);
  await drainDistributionQueue();
  const logOne = await prisma.messageLog.findFirstOrThrow({ where: { electionId: one.election.id } });
  const logTwo = await prisma.messageLog.findFirstOrThrow({ where: { electionId: two.election.id } });
  assert.equal(logOne.provider, 'resend-org');
  assert.equal(logTwo.provider, 'resend');

  const post = (orgId: string, emailId: string | null) => {
    const body = { type: 'email.bounced', data: { email_id: emailId } };
    return api(`/webhooks/resend/org/${orgId}`, { method: 'POST', body, headers: sign(ORG_WEBHOOK, JSON.stringify(body)) });
  };
  assert.equal((await post(one.org.id, logTwo.providerSid)).status, 204);
  assert.equal((await prisma.messageLog.findUniqueOrThrow({ where: { id: logTwo.id } })).status, 'sent', 'another organisation’s message is untouched');
  assert.equal((await post(two.org.id, logTwo.providerSid)).status, 401, 'an organisation without its own webhook secret');
  assert.equal((await post(crypto.randomUUID(), logOne.providerSid)).status, 401, 'unknown organisation: same answer');
  assert.equal((await post(one.org.id, logOne.providerSid)).status, 204);
  assert.equal((await prisma.messageLog.findUniqueOrThrow({ where: { id: logOne.id } })).status, 'bounced');
  // The platform webhook cannot touch an organisation's own-account messages either.
  const body = { type: 'email.delivered', data: { email_id: logOne.providerSid } };
  await api('/webhooks/resend', { method: 'POST', body, headers: sign(PLATFORM_WEBHOOK, JSON.stringify(body)) });
  assert.equal((await prisma.messageLog.findUniqueOrThrow({ where: { id: logOne.id } })).status, 'bounced');
});
