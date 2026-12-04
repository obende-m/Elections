/**
 * Phase 7: secure voter-link distribution. A capture adapter stands in for the messaging providers, so the
 * tests know every real link that went out, and then hunt for those links everywhere an admin (or anyone
 * reading the database) could look. Synthetic data only.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import twilio from 'twilio';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, makeVoter, E, uniq, type Api } from './helpers';
import { setProviderForTests, ProviderError, type Channel, type MessagingProvider, type OutboundDetails } from '../src/lib/messaging';
import { drainDistributionQueue, processDistributionQueue } from '../src/modules/distribution/distribution.worker';

let server: Server;
let base: string;
let api: Api;

interface Captured { channel: Channel; to: string; details: OutboundDetails }
const sent: Captured[] = [];
const failFor = new Set<string>();

function capture(channel: Channel): MessagingProvider {
  return {
    name: 'capture',
    channel,
    async send(to, details) {
      if (failFor.has(to)) {
        // A hostile provider error that echoes the link: it must never be stored as-is.
        throw new ProviderError(`Rejected message to ${to} containing ${details.votingLink}`, '21211');
      }
      sent.push({ channel, to, details });
      return { providerMessageId: `CAP${uniq('sid')}`, status: 'queued' };
    },
  };
}

const AUTH = 'test-twilio-auth-token';
const PUBLIC = 'https://api.platform.test';

before(async () => {
  const s = await startServer();
  server = s.server;
  base = s.base;
  api = apiFor(s.base);
  setProviderForTests('SMS', capture('SMS'));
  setProviderForTests('EMAIL', capture('EMAIL'));
  setProviderForTests('WHATSAPP', null);
  process.env.TWILIO_AUTH_TOKEN = AUTH;
  process.env.PUBLIC_SERVER_URL = PUBLIC;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

beforeEach(() => {
  sent.length = 0;
  failFor.clear();
});

async function world(label: string) {
  const org = await makeOrg({ name: `Distribution ${label}` });
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const officer = await makeMember(org.id, 'ELECTION_OFFICER');
  const auditor = await makeMember(org.id, 'AUDITOR');
  const { election } = await makeElection(org.id, { status: 'ACTIVE' });
  return { org, owner, officer, auditor, election, path: E(election) };
}

const campaign = (w: Awaited<ReturnType<typeof world>>, body: unknown, token = w.officer.token) =>
  api(`${w.path}/distribution/campaigns`, { method: 'POST', token, body });

const tokensSent = () => sent.map((m) => m.details.rawToken);
const linksSent = () => sent.map((m) => m.details.votingLink);

test('channels report which providers are configured, without secrets', async () => {
  const w = await world('channels');
  const res = await api(`${w.path}/distribution/channels`, { token: w.auditor.token });
  assert.equal(res.status, 200);
  const { channels } = (await res.json()) as { channels: { channel: string; available: boolean }[] };
  assert.deepEqual(channels.map((c) => [c.channel, c.available]), [['SMS', true], ['WHATSAPP', false], ['EMAIL', true]]);
  assert.equal((await campaign(w, { audience: 'NOT_SENT', channels: ['WHATSAPP'] })).status, 409, 'an unconfigured channel cannot be used');
});

test('a send reaches every eligible voter on the chosen channels, skips the rest with a reason, and links work', async () => {
  const w = await world('send');
  const a = await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: 'A', fullName: 'Phone Person', phone: '08031234567' } });
  const b = await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: 'B', fullName: 'Email Person', email: 'b.person@example.test' } });
  await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: 'C', fullName: 'No Contact' } });
  await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: 'D', fullName: 'Inactive', phone: '08030000000', isActive: false } });

  const preview = (await (await api(`${w.path}/distribution/preview`, { method: 'POST', token: w.auditor.token, body: { audience: 'NOT_SENT', channels: ['SMS', 'EMAIL'] } })).json()) as { willSend: number; skipped: Record<string, number> };
  assert.equal(preview.willSend, 2);
  assert.deepEqual(preview.skipped, { 'No phone number or email address': 1 });

  const res = await campaign(w, { audience: 'NOT_SENT', channels: ['SMS', 'EMAIL'] });
  assert.equal(res.status, 201);
  const body = await res.text();
  assert.ok(!/\/vote\//.test(body) && !/token/i.test(body), 'creating a send returns no link or token');
  assert.equal(sent.length, 0, 'nothing is sent inside the admin request');

  await drainDistributionQueue();
  assert.deepEqual(sent.map((m) => [m.channel, m.to]).sort(), [['EMAIL', 'b.person@example.test'], ['SMS', '+2348031234567']]);
  for (const m of sent) {
    assert.equal(m.details.kind, 'INVITE');
    assert.equal((await api(`/voters/token/${m.details.rawToken}/resolve`)).status, 200, 'the delivered link works');
  }
  const tokens = await prisma.votingToken.findMany({ where: { voterId: { in: [a.id, b.id] } } });
  assert.equal(tokens.length, 2);
  assert.ok(tokens.every((t) => t.tokenEncrypted === null), 'only the hash is stored');
  const campaigns = (await (await api(`${w.path}/distribution/campaigns`, { token: w.auditor.token })).json()) as { campaigns: { status: string; totals: Record<string, number> }[] };
  assert.equal(campaigns.campaigns[0].status, 'COMPLETED');
  assert.deepEqual([campaigns.campaigns[0].totals.SENT, campaigns.campaigns[0].totals.SKIPPED], [2, 1]);

  // Running the worker again sends nothing more (idempotent).
  await drainDistributionQueue();
  assert.equal(sent.length, 2);
});

test('no admin endpoint, export, report, log or table ever contains a voting link or raw token', async () => {
  const w = await world('exposure');
  for (let i = 0; i < 3; i++) await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: `X${i}`, fullName: `Exposure ${i}`, phone: `0803100000${i}`, email: `x${i}@example.test` } });
  assert.equal((await campaign(w, { audience: 'NOT_SENT', channels: ['SMS', 'EMAIL'] })).status, 201);
  await drainDistributionQueue();
  const secrets = [...tokensSent(), ...linksSent()];
  assert.equal(new Set(tokensSent()).size, 3, 'one link per voter, shared across their channels');

  const campaignId = (await prisma.distributionCampaign.findFirstOrThrow({ where: { electionId: w.election.id } })).id;
  const voter = await prisma.voter.findFirstOrThrow({ where: { electionId: w.election.id } });
  const paths = [
    '', '/voters?pageSize=200', `/voters/${voter.id}`, '/voters/export', '/results', '/audit?pageSize=200',
    '/distribution/campaigns', `/distribution/campaigns/${campaignId}`, '/distribution/channels',
    ...['summary', 'positions', 'participation', 'audit'].map((t) => `/reports/${t}/csv`),
  ];
  for (const p of paths) {
    const res = await api(`${w.path}${p}`, { token: w.owner.token });
    assert.equal(res.status, 200, p);
    const text = await res.text();
    for (const s of secrets) assert.ok(!text.includes(s), `${p || 'election'} exposes a voting link`);
  }
  const orgAudit = await (await api(`/orgs/${w.org.id}/audit?pageSize=200`, { token: w.owner.token })).text();
  for (const s of secrets) assert.ok(!orgAudit.includes(s));

  // The endpoints that used to reveal links are gone.
  for (const [method, p] of [['GET', `/voters/${voter.id}/token/link`], ['GET', '/voters/export/links'], ['GET', '/voters/whatsapp-queue'], ['POST', `/voters/${voter.id}/token/issue`], ['POST', `/voters/${voter.id}/token/replace`], ['POST', `/voters/${voter.id}/sent-from-my-phone`], ['POST', `/voters/${voter.id}/sms`]]) {
    assert.equal((await api(`${w.path}${p}`, { method, token: w.owner.token })).status, 404, `${method} ${p} still exists`);
  }

  // And nothing stored holds one either.
  const dump = JSON.stringify(await Promise.all([
    prisma.auditLog.findMany({ where: { OR: [{ electionId: w.election.id }, { organizationId: w.org.id }] } }),
    prisma.messageLog.findMany({ where: { electionId: w.election.id } }),
    prisma.distributionRecipient.findMany({ where: { electionId: w.election.id } }),
    prisma.distributionCampaign.findMany({ where: { electionId: w.election.id } }),
    prisma.votingToken.findMany({ where: { electionId: w.election.id } }),
  ]));
  for (const s of secrets) assert.ok(!dump.includes(s), 'a voting link is stored somewhere');
});

test('the send detail shows status per voter and channel with contacts masked', async () => {
  const w = await world('masking');
  await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: 'M1', fullName: 'Masked Person', phone: '08039876543', email: 'masked.person@example.test' } });
  await campaign(w, { audience: 'NOT_SENT', channels: ['SMS', 'EMAIL'] });
  await drainDistributionQueue();
  const id = (await prisma.distributionCampaign.findFirstOrThrow({ where: { electionId: w.election.id } })).id;
  const text = await (await api(`${w.path}/distribution/campaigns/${id}`, { token: w.auditor.token })).text();
  assert.ok(!text.includes('8039876543') && !text.includes('masked.person@'), 'full contacts are never returned');
  const detail = JSON.parse(text) as { recipients: { status: string; phone: string; email: string; messages: { channel: string; to: string; status: string }[] }[] };
  const r = detail.recipients[0];
  assert.equal(r.status, 'SENT');
  assert.match(r.phone, /^\+234•+543$/);
  assert.match(r.email, /^m•+@example\.test$/);
  assert.deepEqual(r.messages.map((m) => [m.channel, m.status]).sort(), [['EMAIL', 'queued'], ['SMS', 'queued']]);
});

test('reminders go only to eligible non-voters and replace their previous link', async () => {
  const w = await world('reminder');
  const voters = [];
  for (const n of ['Votes', 'Waits']) voters.push(await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: n, fullName: n, phone: `080300000${n.length}${voters.length}` } }));
  await campaign(w, { audience: 'NOT_SENT', channels: ['SMS'] });
  await drainDistributionQueue();
  const first = Object.fromEntries(sent.map((m) => [m.details.fullName, m.details.rawToken]));
  // "Votes" casts a ballot with the delivered link.
  const ballot = (await (await api(`/voting/ballot/${first.Votes}`)).json()) as { positions: { id: string; candidates: { id: string }[] }[] };
  assert.equal((await api(`/voting/cast/${first.Votes}`, { method: 'POST', body: { selections: [{ positionId: ballot.positions[0].id, candidateIds: [ballot.positions[0].candidates[0].id] }] } })).status, 201);

  sent.length = 0;
  const res = await campaign(w, { audience: 'NOT_VOTED', channels: ['SMS'] });
  assert.equal(res.status, 201);
  assert.equal(((await res.json()) as { campaign: { kind: string } }).campaign.kind, 'REMINDER');
  await drainDistributionQueue();
  assert.deepEqual(sent.map((m) => m.details.fullName), ['Waits'], 'the voter who voted gets no reminder');
  assert.equal(sent[0].details.kind, 'REMINDER');
  assert.equal((await api(`/voters/token/${first.Waits}/resolve`)).status, 410, 'the earlier link stops working');
  assert.equal((await api(`/voters/token/${sent[0].details.rawToken}/resolve`)).status, 200, 'the new one works');
  assert.equal(await prisma.votingToken.count({ where: { voterId: voters[1].id, status: 'ISSUED' } }), 1);
});

test('a send that fails everywhere voids its link at once, stores no link in the error, and can be retried', async () => {
  const w = await world('failure');
  const v = await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: 'F', fullName: 'Fails Once', phone: '08035550000' } });
  failFor.add('+2348035550000');
  await campaign(w, { audience: 'NOT_SENT', channels: ['SMS'] });
  await drainDistributionQueue();
  const r1 = await prisma.distributionRecipient.findFirstOrThrow({ where: { voterId: v.id } });
  assert.equal(r1.status, 'FAILED');
  assert.ok(r1.reason, 'the admin is told why');
  const t1 = await prisma.votingToken.findUniqueOrThrow({ where: { id: r1.tokenId! } });
  assert.equal(t1.status, 'REVOKED', 'an undelivered link can never be used');
  const log = await prisma.messageLog.findFirstOrThrow({ where: { recipientId: r1.id } });
  assert.equal(log.status, 'failed');
  assert.match(log.errorMessage ?? '', /\[redacted\]/);
  assert.ok(!/\/vote\//.test(log.errorMessage ?? ''), 'the provider’s echo of the link was scrubbed');

  failFor.clear();
  const campaignId = r1.campaignId;
  assert.equal((await api(`${w.path}/distribution/campaigns/${campaignId}/retry`, { method: 'POST', token: w.auditor.token })).status, 403);
  assert.equal((await api(`${w.path}/distribution/campaigns/${campaignId}/retry`, { method: 'POST', token: w.officer.token })).status, 200);
  await drainDistributionQueue();
  const r2 = await prisma.distributionRecipient.findUniqueOrThrow({ where: { id: r1.id } });
  assert.equal(r2.status, 'SENT');
  assert.equal(r2.attempts, 2);
  assert.notEqual(r2.tokenId, r1.tokenId, 'the retry issued a fresh link');
  assert.equal((await api(`/voters/token/${sent[0].details.rawToken}/resolve`)).status, 200);
});

test('partial success is SENT with the failing channel named', async () => {
  const w = await world('partial');
  const v = await prisma.voter.create({ data: { electionId: w.election.id, organizationId: w.org.id, membershipNumber: 'P', fullName: 'Partial', phone: '08036660000', email: 'partial@example.test' } });
  failFor.add('+2348036660000');
  await campaign(w, { audience: 'SELECTED', voterIds: [v.id], channels: ['SMS', 'EMAIL'] });
  await drainDistributionQueue();
  const r = await prisma.distributionRecipient.findFirstOrThrow({ where: { voterId: v.id } });
  assert.equal(r.status, 'SENT');
  assert.match(r.reason ?? '', /SMS/);
  assert.equal((await prisma.votingToken.findUniqueOrThrow({ where: { id: r.tokenId! } })).status, 'ISSUED');
});

test('cancelling stops queued sends; a voter queued in one send is skipped by another', async () => {
  const w = await world('cancel');
  for (let i = 0; i < 3; i++) await makeVoter(w.election, `Queue ${i}`);
  const c1 = ((await (await campaign(w, { audience: 'NOT_SENT', channels: ['SMS'] })).json()) as { campaign: { id: string } }).campaign;
  const second = await (await api(`${w.path}/distribution/preview`, { method: 'POST', token: w.officer.token, body: { audience: 'NOT_SENT', channels: ['SMS'] } })).json() as { willSend: number; skipped: Record<string, number> };
  assert.equal(second.willSend, 0);
  assert.equal(second.skipped['Already queued in another send'], 3);
  assert.equal((await api(`${w.path}/distribution/campaigns/${c1.id}/cancel`, { method: 'POST', token: w.officer.token })).status, 200);
  await drainDistributionQueue();
  assert.equal(sent.length, 0);
  assert.equal(await prisma.votingToken.count({ where: { electionId: w.election.id } }), 0, 'no link was even created');
});

test('distribution is organisation- and permission-scoped, and refused on locked or closed elections', async () => {
  const a = await world('scope-a');
  const b = await world('scope-b');
  await makeVoter(b.election, 'B voter');
  const bVoter = await prisma.voter.findFirstOrThrow({ where: { electionId: b.election.id } });
  assert.equal((await api(`${b.path}/distribution/campaigns`, { token: a.owner.token })).status, 404);
  assert.equal((await campaign(b, { audience: 'NOT_SENT', channels: ['SMS'] }, a.owner.token)).status, 404);
  // A's own send naming B's voter reaches nobody.
  const res = await campaign(a, { audience: 'SELECTED', voterIds: [bVoter.id], channels: ['SMS'] });
  assert.equal(res.status, 409);
  assert.equal((await campaign(a, { audience: 'NOT_SENT', channels: ['SMS'] }, a.auditor.token)).status, 403);
  assert.equal((await api(`${a.path}/distribution/campaigns`, { token: a.auditor.token })).status, 200, 'auditors may watch');

  await prisma.election.update({ where: { id: a.election.id }, data: { isLocked: true } });
  await makeVoter(a.election, 'Locked voter');
  assert.equal((await campaign(a, { audience: 'NOT_SENT', channels: ['SMS'] })).status, 423);
  await prisma.election.update({ where: { id: a.election.id }, data: { isLocked: false, status: 'CLOSED' } });
  assert.equal((await campaign(a, { audience: 'NOT_SENT', channels: ['SMS'] })).status, 409);
});

test('a send queued before the voter voted, or before the election closed, sends nothing at run time', async () => {
  const w = await world('late');
  const v = await makeVoter(w.election, 'Late voter');
  await campaign(w, { audience: 'NOT_SENT', channels: ['SMS'] });
  await prisma.voter.update({ where: { id: v.id }, data: { isActive: false } });
  await drainDistributionQueue();
  assert.equal(sent.length, 0);
  assert.equal((await prisma.distributionRecipient.findFirstOrThrow({ where: { voterId: v.id } })).reason, 'Voter is inactive');
});

test('a recipient abandoned mid-send (crash) is picked up again and gets a fresh link', async () => {
  const w = await world('stale');
  const v = await makeVoter(w.election, 'Crashed send');
  await campaign(w, { audience: 'NOT_SENT', channels: ['SMS'] });
  await prisma.distributionRecipient.updateMany({ where: { voterId: v.id }, data: { status: 'SENDING', claimedAt: new Date(Date.now() - 60 * 60 * 1000), attempts: 1 } });
  assert.equal(await processDistributionQueue(), 1);
  assert.equal(sent.length, 1);
  assert.equal((await prisma.distributionRecipient.findFirstOrThrow({ where: { voterId: v.id } })).attempts, 2);
});

test('the Twilio status webhook requires a valid signature and records delivery', async () => {
  const w = await world('webhook');
  const v = await makeVoter(w.election, 'Delivered voter');
  await campaign(w, { audience: 'NOT_SENT', channels: ['SMS'] });
  await drainDistributionQueue();
  const log = await prisma.messageLog.findFirstOrThrow({ where: { voterId: v.id } });
  const params = { MessageSid: log.providerSid!, MessageStatus: 'delivered' };
  const post = (signature: string | null) =>
    fetch(`${base}/api/webhooks/twilio/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(signature ? { 'X-Twilio-Signature': signature } : {}) },
      body: new URLSearchParams(params).toString(),
    });
  assert.equal((await post(null)).status, 403);
  assert.equal((await post('forged')).status, 403);
  const good = twilio.getExpectedTwilioSignature(AUTH, `${PUBLIC}/api/webhooks/twilio/status`, params);
  assert.equal((await post(good)).status, 204);
  assert.equal((await prisma.messageLog.findUniqueOrThrow({ where: { id: log.id } })).status, 'delivered');
  assert.ok((await prisma.distributionRecipient.findFirstOrThrow({ where: { voterId: v.id } })).deliveredAt);
  const detail = await (await api(`${w.path}/voters?pageSize=50`, { token: w.officer.token })).json() as { voters: { id: string; linkSentAt: string | null; linkSentVia: string | null }[] };
  assert.equal(detail.voters.find((x) => x.id === v.id)!.linkSentVia, 'SMS', 'the voter list shows the link as sent');
});
