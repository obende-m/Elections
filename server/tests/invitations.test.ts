/**
 * Member invitations, password reset delivery, and approval/rejection emails (Phases 4/5).
 * Emails go to a capture adapter; the link secret is read from it the way the invitee would.
 * Synthetic data only.
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeUser, addMember, uniq, PASSWORD, type Api } from './helpers';
import { setProviderForTests, type EmailMessage, type MessagingProvider } from '../src/lib/messaging';

let server: Server;
let api: Api;

interface Mail { to: string; message: EmailMessage }
const mail: Mail[] = [];
let failEmail = false;

const captureEmail: MessagingProvider = {
  name: 'capture',
  channel: 'EMAIL',
  async send() {
    throw new Error('voting-link sends are not used here');
  },
  async sendEmail(to, message) {
    if (failEmail) throw new Error(`provider rejected ${message.text}`);
    mail.push({ to, message });
    return { providerMessageId: uniq('m'), status: 'sent' };
  },
};

/** The secret from the last email's link (it lives after '#'). */
function secretFrom(m: Mail | undefined): string {
  const match = m?.message.text.match(/#([A-Za-z0-9_-]{20,})/);
  assert.ok(match, 'the email carries a link');
  return match![1];
}

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  setProviderForTests('EMAIL', captureEmail);
});

after(async () => {
  setProviderForTests('EMAIL', null);
  server.close();
  await prisma.$disconnect();
});

beforeEach(() => {
  mail.length = 0;
  failEmail = false;
});

const invite = (orgId: string, token: string, body: unknown) => api(`/orgs/${orgId}/invitations`, { method: 'POST', token, body });
const preview = (secret: string) => api('/public/invitations/preview', { method: 'POST', body: { token: secret } });
const accept = (body: unknown) => api('/public/invitations/accept', { method: 'POST', body });

test('a new person is invited by email, creates their account, and gets exactly the invited role', async () => {
  const org = await makeOrg({ name: 'Invite Org' });
  const owner = await makeMember(org.id, 'ORG_OWNER', 'Olu Owner');
  const email = `${uniq('new')}@example.test`;

  const res = await invite(org.id, owner.token, { email: email.toUpperCase(), role: 'COMMITTEE_MEMBER' });
  assert.equal(res.status, 201);
  const { invitation } = (await res.json()) as { invitation: Record<string, unknown> };
  assert.equal(invitation.email, email, 'stored lower-cased');
  assert.equal(invitation.status, 'PENDING');

  assert.equal(mail.length, 1);
  assert.equal(mail[0].to, email);
  assert.match(mail[0].message.subject, /Invite Org/);
  assert.match(mail[0].message.text, /Olu Owner has invited you to join Invite Org as Committee member/);
  const secret = secretFrom(mail[0]);
  assert.match(mail[0].message.text, new RegExp(`/invite#${secret}`), 'the secret is in the fragment, never the path');

  // The inviter never gets the link: not in the response, the list, the audit trail, or the stored row.
  const list = await (await api(`/orgs/${org.id}/invitations`, { token: owner.token })).text();
  const audit = await (await api(`/orgs/${org.id}/audit`, { token: owner.token })).text();
  const row = JSON.stringify(await prisma.organizationInvitation.findMany({ where: { organizationId: org.id } }));
  for (const text of [JSON.stringify(invitation), list, audit, row]) assert.ok(!text.includes(secret));

  const p = (await (await preview(secret)).json()) as { organization: { name: string }; roleLabel: string; email: string; accountExists: boolean };
  assert.deepEqual([p.organization.name, p.roleLabel, p.email, p.accountExists], ['Invite Org', 'Committee member', email, false]);

  assert.equal((await accept({ token: secret, fullName: 'Nia New', password: 'short' })).status, 400, 'platform password rule');
  const ok = await accept({ token: secret, fullName: 'Nia New', password: 'a-long-enough-password' });
  assert.equal(ok.status, 201);

  const login = await api('/auth/login', { method: 'POST', body: { email, password: 'a-long-enough-password' } });
  assert.equal(login.status, 200);
  const { user } = (await login.json()) as { user: { organizations: { organizationId: string; role: string }[]; platformRole: string | null } };
  assert.deepEqual(user.organizations.map((o) => [o.organizationId, o.role]), [[org.id, 'COMMITTEE_MEMBER']]);
  assert.equal(user.platformRole, null);

  assert.equal((await accept({ token: secret, fullName: 'Again', password: 'a-long-enough-password' })).status, 410, 'a link works once');
  assert.equal((await preview(secret)).status, 410);
  assert.ok(await prisma.auditLog.findFirst({ where: { organizationId: org.id, action: 'MEMBER_INVITATION_ACCEPTED' } }));
});

test('someone with an existing account must prove it with that account’s password; nothing else about it changes', async () => {
  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const existing = await makeUser({ fullName: 'Existing Person' });
  const other = await makeOrg();
  await addMember(other.id, existing.id, 'ORG_ADMIN');

  await invite(org.id, owner.token, { email: existing.email, role: 'AUDITOR' });
  const secret = secretFrom(mail[0]);
  assert.equal(((await (await preview(secret)).json()) as { accountExists: boolean }).accountExists, true);

  assert.equal((await accept({ token: secret, password: 'not-their-password' })).status, 403, 'the link alone cannot attach an account');
  assert.equal(await prisma.organizationMembership.count({ where: { organizationId: org.id, userId: existing.id } }), 0);
  assert.ok(await prisma.auditLog.findFirst({ where: { organizationId: org.id, action: 'MEMBER_INVITATION_ACCEPT_FAILED' } }));

  const before = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
  assert.equal((await accept({ token: secret, fullName: 'Renamed By Link', password: PASSWORD })).status, 201);
  const afterUser = await prisma.user.findUniqueOrThrow({ where: { id: existing.id } });
  assert.equal(afterUser.fullName, before.fullName, 'name not changed by the invitation');
  assert.equal(afterUser.passwordHash, before.passwordHash, 'password not changed');
  const roles = await prisma.organizationMembership.findMany({ where: { userId: existing.id }, select: { organizationId: true, role: true } });
  assert.deepEqual(new Map(roles.map((r) => [r.organizationId, r.role])), new Map([[org.id, 'AUDITOR'], [other.id, 'ORG_ADMIN']]), 'other organisation untouched');
});

test('resend sends a new link and kills the old one; revoke and expiry end it; limits apply', async () => {
  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const email = `${uniq('r')}@example.test`;
  const { invitation } = (await (await invite(org.id, owner.token, { email, role: 'ELECTION_OFFICER' })).json()) as { invitation: { id: string } };
  const first = secretFrom(mail[0]);

  assert.equal((await api(`/orgs/${org.id}/invitations/${invitation.id}/resend`, { method: 'POST', token: owner.token })).status, 429, 'cooldown');
  await prisma.organizationInvitation.update({ where: { id: invitation.id }, data: { lastSentAt: new Date(Date.now() - 120_000) } });
  assert.equal((await api(`/orgs/${org.id}/invitations/${invitation.id}/resend`, { method: 'POST', token: owner.token })).status, 200);
  const second = secretFrom(mail[1]);
  assert.notEqual(first, second);
  assert.equal((await preview(first)).status, 404, 'the old link is dead');
  assert.equal((await preview(second)).status, 200);

  assert.equal((await invite(org.id, owner.token, { email, role: 'AUDITOR' })).status, 409, 'one pending invitation per person');

  await prisma.organizationInvitation.update({ where: { id: invitation.id }, data: { sendCount: 5, lastSentAt: new Date(Date.now() - 120_000) } });
  assert.equal((await api(`/orgs/${org.id}/invitations/${invitation.id}/resend`, { method: 'POST', token: owner.token })).status, 429, 'send cap');

  assert.equal((await api(`/orgs/${org.id}/invitations/${invitation.id}`, { method: 'DELETE', token: owner.token })).status, 200);
  assert.equal((await preview(second)).status, 410, 'revoked');
  assert.equal((await accept({ token: second, fullName: 'X', password: 'a-long-enough-password' })).status, 410);

  // Expired: refused, and a fresh invitation to the same person is then allowed.
  const again = (await (await invite(org.id, owner.token, { email, role: 'AUDITOR' })).json()) as { invitation: { id: string } };
  const third = secretFrom(mail.at(-1));
  await prisma.organizationInvitation.update({ where: { id: again.invitation.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await accept({ token: third, fullName: 'X', password: 'a-long-enough-password' })).status, 410);
  const listed = (await (await api(`/orgs/${org.id}/invitations`, { token: owner.token })).json()) as { invitations: { id: string; status: string }[] };
  assert.equal(listed.invitations.find((i) => i.id === again.invitation.id)?.status, 'EXPIRED');
  assert.equal((await invite(org.id, owner.token, { email, role: 'AUDITOR' })).status, 201);
});

test('only member managers invite, within their own powers; members and other organisations are refused', async () => {
  const org = await makeOrg();
  const chair = await makeMember(org.id, 'COMMITTEE_CHAIR');
  const auditor = await makeMember(org.id, 'AUDITOR');
  const outsider = await makeMember((await makeOrg()).id, 'ORG_OWNER');
  const email = () => `${uniq('p')}@example.test`;
  assert.equal((await invite(org.id, chair.token, { email: email(), role: 'ORG_OWNER' })).status, 403, 'a chair cannot invite an owner');
  assert.equal((await invite(org.id, chair.token, { email: email(), role: 'COMMITTEE_MEMBER' })).status, 201);
  assert.equal((await invite(org.id, auditor.token, { email: email(), role: 'AUDITOR' })).status, 403);
  assert.equal((await api(`/orgs/${org.id}/invitations`, { token: auditor.token })).status, 403, 'invitee emails are not for everyone');
  assert.equal((await invite(org.id, outsider.token, { email: email(), role: 'AUDITOR' })).status, 404);
  assert.equal((await invite(org.id, chair.token, { email: chair.user.email, role: 'AUDITOR' })).status, 409, 'already a member');
});

test('when the email cannot be sent, nothing is left behind and the inviter is told', async () => {
  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  failEmail = true;
  const res = await invite(org.id, owner.token, { email: `${uniq('f')}@example.test`, role: 'AUDITOR' });
  assert.equal(res.status, 502);
  const body = await res.text();
  assert.ok(!/provider rejected/.test(body), 'the provider’s message (which could echo the link) is not passed on');
  assert.equal(await prisma.organizationInvitation.count({ where: { organizationId: org.id } }), 0);

  setProviderForTests('EMAIL', null);
  const prev = process.env.MESSAGING_DEV_LOG;
  delete process.env.MESSAGING_DEV_LOG;
  try {
    const off = await invite(org.id, owner.token, { email: `${uniq('f')}@example.test`, role: 'AUDITOR' });
    assert.equal(off.status, 503);
    assert.equal(((await off.json()) as { code: string }).code, 'EMAIL_NOT_CONFIGURED');
  } finally {
    if (prev) process.env.MESSAGING_DEV_LOG = prev;
    setProviderForTests('EMAIL', captureEmail);
  }
});

test('an invitation to a suspended organisation cannot be accepted', async () => {
  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  await invite(org.id, owner.token, { email: `${uniq('s')}@example.test`, role: 'AUDITOR' });
  const secret = secretFrom(mail[0]);
  await prisma.organization.update({ where: { id: org.id }, data: { status: 'SUSPENDED' } });
  assert.equal((await accept({ token: secret, fullName: 'X', password: 'a-long-enough-password' })).status, 409);
});

test('two simultaneous acceptances of one link create exactly one membership', async () => {
  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const email = `${uniq('race')}@example.test`;
  await invite(org.id, owner.token, { email, role: 'AUDITOR' });
  const secret = secretFrom(mail[0]);
  const results = await Promise.all(Array.from({ length: 4 }, () => accept({ token: secret, fullName: 'Racer', password: 'a-long-enough-password' })));
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal(await prisma.user.count({ where: { email } }), 1);
  assert.equal(await prisma.organizationMembership.count({ where: { organizationId: org.id, user: { email } } }), 1);
});

test('forgot password emails a working reset link, and answers identically for unknown addresses', async () => {
  const user = await makeUser({ email: `${uniq('Reset')}@Example.test` });
  const known = await api('/auth/forgot-password', { method: 'POST', body: { email: user.email.toLowerCase() } });
  const unknown = await api('/auth/forgot-password', { method: 'POST', body: { email: `${uniq('nobody')}@example.test` } });
  const strip = (b: Record<string, unknown>) => ({ ...b, devToken: undefined });
  assert.deepEqual(strip((await known.json()) as Record<string, unknown>), strip((await unknown.json()) as Record<string, unknown>));
  for (let i = 0; i < 50 && mail.length === 0; i++) await new Promise((r) => setTimeout(r, 20)); // sent in the background
  assert.equal(mail.length, 1, 'only the real account gets an email (found case-insensitively)');
  assert.match(mail[0].message.text, /\/admin\/reset-password#/);
  const secret = secretFrom(mail[0]);
  assert.equal((await api('/auth/reset-password', { method: 'POST', body: { token: secret, password: 'brand-new-password-1' } })).status, 204);
  assert.equal((await api('/auth/login', { method: 'POST', body: { email: user.email, password: 'brand-new-password-1' } })).status, 200);
});

test('approving or rejecting a registration emails its owners; a failed email never blocks the decision', async () => {
  const staff = await makeUser({ platformRole: 'PLATFORM_SUPER_ADMIN' });
  const { tokenFor } = await import('./helpers');
  const t = tokenFor(staff);
  const decide = (id: string, body: unknown) => api(`/platform/organizations/${id}/status`, { method: 'POST', token: t, body });

  const approve = await makeOrg({ status: 'PENDING_APPROVAL', name: 'Pending Club' });
  const owner = await makeMember(approve.id, 'ORG_OWNER');
  assert.equal((await decide(approve.id, { status: 'ACTIVE' })).status, 200);
  assert.deepEqual(mail.map((m) => [m.to, m.message.subject]), [[owner.user.email, 'Pending Club is approved']]);

  mail.length = 0;
  const reject = await makeOrg({ status: 'PENDING_APPROVAL', name: 'Doubtful Society' });
  const owner2 = await makeMember(reject.id, 'ORG_OWNER');
  assert.equal((await decide(reject.id, { status: 'REJECTED', reason: 'Could not verify the <b>registration</b> number' })).status, 200);
  assert.equal(mail[0].to, owner2.user.email);
  assert.match(mail[0].message.text, /Reason given: Could not verify the <b>registration<\/b> number/);
  assert.ok(mail[0].message.html.includes('&lt;b&gt;registration&lt;/b&gt;'), 'reason is escaped in HTML');

  failEmail = true;
  const third = await makeOrg({ status: 'PENDING_APPROVAL' });
  await makeMember(third.id, 'ORG_OWNER');
  assert.equal((await decide(third.id, { status: 'ACTIVE' })).status, 200, 'decision stands');
  assert.equal((await prisma.organization.findUniqueOrThrow({ where: { id: third.id } })).status, 'ACTIVE');
  const log = await prisma.auditLog.findFirst({ where: { organizationId: third.id, action: 'ORGANIZATION_DECISION_EMAILED' } });
  assert.deepEqual((log?.metadata as { sent: number; failed: number }), { ...(log?.metadata as object), sent: 0, failed: 1 });
});
