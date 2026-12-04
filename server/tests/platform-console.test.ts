/**
 * Platform console (Phase 3) and organisation self-registration (Phase 4). The console must let staff run
 * the platform while never exposing an organisation's election data. Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, PASSWORD, startServer, apiFor, makeUser, makeOrg, makeMember, tokenFor, makeElection, makeVoter, uniq, type Api } from './helpers';

let server: Server;
let api: Api;
let superTok: string;
let superUser: { id: string };
let adminTok: string;
let supportTok: string;
let world: { orgId: string; ownerTok: string; voterName: string };

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  const su = await makeUser({ platformRole: 'PLATFORM_SUPER_ADMIN', fullName: 'Console Super' });
  superUser = su;
  superTok = tokenFor(su);
  adminTok = tokenFor(await makeUser({ platformRole: 'PLATFORM_ADMIN' }));
  supportTok = tokenFor(await makeUser({ platformRole: 'PLATFORM_SUPPORT' }));
  // A populated organisation whose internals must never show up in the console.
  const org = await makeOrg({ name: 'Console Visible Org' });
  const owner = await makeMember(org.id, 'ORG_OWNER', 'Org Owner Person');
  const { election } = await makeElection(org.id, { status: 'ACTIVE' });
  const voterName = `Secret Voter ${uniq('v')}`;
  await makeVoter(election, voterName);
  await api(`/orgs/${org.id}/members`, { method: 'POST', token: owner.token, body: { email: `${uniq('m')}@example.test`, fullName: 'Internal Member', role: 'AUDITOR', password: 'a-long-initial-password' } });
  world = { orgId: org.id, ownerTok: owner.token, voterName };
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

test('console endpoints are platform-only; support may view but not manage', async () => {
  for (const p of ['/platform/overview', '/platform/health', '/platform/organizations', `/platform/organizations/${world.orgId}`, '/platform/audit']) {
    assert.equal((await api(p)).status, 401, `${p} unauthenticated`);
    assert.equal((await api(p, { token: world.ownerTok })).status, 403, `${p} org owner`);
    assert.equal((await api(p, { token: adminTok })).status, 200, `${p} platform admin`);
  }
  assert.equal((await api('/platform/overview', { token: supportTok })).status, 200);
  assert.equal((await api('/platform/audit', { token: supportTok })).status, 403, 'support cannot read the platform audit trail');
  assert.equal((await api('/platform/staff', { token: adminTok })).status, 403, 'only super admins manage staff');
  assert.equal((await api('/platform/staff', { token: superTok })).status, 200);
});

test('overview and organisation detail carry counts and contacts, never election data', async () => {
  const overview = await (await api('/platform/overview', { token: adminTok })).json() as { organizations: Record<string, number>; activeUsers: number };
  assert.ok((overview.organizations.ACTIVE ?? 0) >= 1);
  assert.ok(overview.activeUsers >= 1);
  const res = await api(`/platform/organizations/${world.orgId}`, { token: adminTok });
  assert.equal(res.status, 200);
  const text = await res.text();
  const detail = JSON.parse(text) as { owners: { fullName: string }[]; counts: { elections: number; members: number } };
  assert.deepEqual(detail.owners.map((o) => o.fullName), ['Org Owner Person']);
  assert.equal(detail.counts.elections, 1);
  assert.equal(detail.counts.members, 2);
  for (const leak of [world.voterName, 'Alpha', 'Bravo', 'Internal Member']) assert.ok(!text.includes(leak), `organisation detail leaks ${leak}`);
  assert.equal((await api('/platform/organizations/00000000-0000-0000-0000-000000000000', { token: adminTok })).status, 404);
});

test('health reports dependency status without revealing secrets', async () => {
  const res = await api('/platform/health', { token: supportTok });
  const text = await res.text();
  const body = JSON.parse(text) as { database: string };
  assert.equal(body.database, 'ok');
  for (const secret of [process.env.JWT_SECRET!, process.env.TOKEN_ENCRYPTION_KEY!, process.env.DATABASE_URL!]) assert.ok(!text.includes(secret));
});

test('platform staff: grant, change and revoke on existing accounts only; no self-change; audited', async () => {
  const person = await makeUser({ fullName: 'Future Staff' });
  const set = (email: string, role: string | null, token = superTok) => api('/platform/staff', { method: 'POST', token, body: { email, role } });
  assert.equal((await set(`${uniq('nobody')}@example.test`, 'PLATFORM_SUPPORT')).status, 404, 'no account, no grant');
  assert.equal((await set(person.email.toUpperCase(), 'PLATFORM_SUPPORT')).status, 200);
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: person.id } })).platformRole, 'PLATFORM_SUPPORT');
  const staffTok = tokenFor(person);
  assert.equal((await api('/platform/overview', { token: staffTok })).status, 200, 'the new role applies at once');
  assert.equal((await api(`/orgs/${world.orgId}`, { token: staffTok })).status, 404, 'a platform role never opens an organisation');
  assert.equal((await set(person.email, 'PLATFORM_ADMIN')).status, 200);
  assert.equal((await set(person.email, null)).status, 200);
  assert.equal((await api('/platform/overview', { token: staffTok })).status, 403);
  const me = await prisma.user.findUniqueOrThrow({ where: { id: superUser.id } });
  assert.equal((await set(me.email, null)).status, 409, 'cannot remove your own role');
  assert.equal((await set(person.email, 'PLATFORM_SUPER_ADMIN', adminTok)).status, 403, 'platform admins cannot mint super admins');
  assert.equal(await prisma.auditLog.count({ where: { targetId: person.id, action: { in: ['PLATFORM_ROLE_GRANTED', 'PLATFORM_ROLE_REVOKED'] } } }), 3);
});

test('platform audit shows platform events and organisation lifecycle, never organisation internals', async () => {
  const created = await api('/platform/organizations', { method: 'POST', token: adminTok, body: { name: 'Audit Trail Org', slug: uniq('aud').toLowerCase(), owner: { email: `${uniq('o')}@example.test`, fullName: 'Audit Owner', password: 'a-long-initial-password' } } });
  assert.equal(created.status, 201);
  const body = await (await api('/platform/audit?pageSize=200', { token: adminTok })).json() as { entries: { action: string; actorName: string | null }[] };
  const actions = new Set(body.entries.map((e) => e.action));
  assert.ok(actions.has('ORGANIZATION_CREATED'));
  assert.ok(actions.has('PLATFORM_ROLE_GRANTED'));
  for (const internal of ['MEMBER_ADDED', 'VOTER_CREATED', 'TOKEN_ISSUED', 'VOTE_CAST', 'ELECTION_CREATED', 'VOTE_RECORDS_VIEWED']) {
    assert.ok(!actions.has(internal), `platform audit includes organisation-internal ${internal}`);
  }
  assert.ok(!JSON.stringify(body).includes(world.voterName));
});

// ---- Self-registration. These five calls are within the 5-per-hour limit; the limit test runs last. ----

const registration = (over: Record<string, unknown> = {}) => ({
  name: 'Riverside Alumni',
  slug: uniq('riverside').toLowerCase(),
  type: 'ALUMNI_ASSOCIATION',
  contactEmail: 'contact@example.test',
  timezone: 'Africa/Lagos',
  owner: { email: `${uniq('founder')}@example.test`, fullName: 'Founder Person', password: 'founder-password-123' },
  ...over,
});

test('self-registration creates a PENDING organisation whose owner can sign in but use nothing until approved', async () => {
  const input = registration();
  const res = await api('/public/organizations/register', { method: 'POST', body: input });
  assert.equal(res.status, 201);
  const { organization } = (await res.json()) as { organization: { id: string; status: string } };
  assert.equal(organization.status, 'PENDING_APPROVAL');

  const login = await api('/auth/login', { method: 'POST', body: { email: input.owner.email, password: input.owner.password } });
  assert.equal(login.status, 200);
  const { accessToken, user } = (await login.json()) as { accessToken: string; user: { platformRole: string | null; organizations: { organizationId: string; organizationStatus: string; role: string }[] } };
  assert.equal(user.platformRole, null, 'registering never grants platform roles');
  assert.deepEqual(user.organizations.map((o) => [o.organizationId, o.organizationStatus, o.role]), [[organization.id, 'PENDING_APPROVAL', 'ORG_OWNER']]);
  assert.equal((await api(`/orgs/${organization.id}`, { token: accessToken })).status, 200, 'can see the profile and its status');
  assert.equal((await api(`/orgs/${organization.id}/elections`, { method: 'POST', token: accessToken, body: { title: 'Too early', year: 2026 } })).status, 403);

  const pending = (await (await api('/platform/overview', { token: adminTok })).json()) as { pendingApprovals: { id: string }[] };
  assert.ok(pending.pendingApprovals.some((p) => p.id === organization.id), 'appears in the approval queue');
  assert.equal((await api(`/platform/organizations/${organization.id}/status`, { method: 'POST', token: adminTok, body: { status: 'ACTIVE' } })).status, 200);
  assert.equal((await api(`/orgs/${organization.id}/elections`, { method: 'POST', token: accessToken, body: { title: 'First election', year: 2026 } })).status, 201, 'works once approved');
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'ORGANIZATION_REGISTERED', organizationId: organization.id } }));
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'ORGANIZATION_APPROVED', organizationId: organization.id } }));
});

test('registering with an existing account requires that account’s password (no attaching other people)', async () => {
  const victim = await makeUser({ fullName: 'Existing Person' });
  const wrong = await api('/public/organizations/register', { method: 'POST', body: registration({ owner: { email: victim.email, fullName: 'Impostor', password: 'not-their-password-1' } }) });
  assert.equal(wrong.status, 409);
  assert.equal(await prisma.organizationMembership.count({ where: { userId: victim.id } }), 0, 'nothing was attached to the account');
  const right = await api('/public/organizations/register', { method: 'POST', body: registration({ owner: { email: victim.email, fullName: 'Ignored', password: PASSWORD } }) });
  assert.equal(right.status, 201);
  const after = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } });
  assert.equal(after.fullName, 'Existing Person', 'the existing account is linked unchanged');
});

test('reserved and duplicate identifiers are refused; registration can be switched off', async () => {
  assert.equal((await api('/public/organizations/register', { method: 'POST', body: registration({ slug: 'platform' }) })).status, 409);
  const taken = await prisma.organization.findFirstOrThrow({ where: { id: world.orgId } });
  assert.equal((await api('/public/organizations/register', { method: 'POST', body: registration({ slug: taken.slug }) })).status, 409);

  process.env.PUBLIC_REGISTRATION_ENABLED = 'false';
  try {
    assert.deepEqual(await (await api('/public/registration')).json(), { enabled: false });
    assert.equal((await api('/public/organizations/register', { method: 'POST', body: registration() })).status, 404);
  } finally {
    delete process.env.PUBLIC_REGISTRATION_ENABLED;
  }
});

test('registration is rate-limited per IP', async () => {
  // Five attempts were used above; the sixth within the hour is refused before any work is done.
  const res = await api('/public/organizations/register', { method: 'POST', body: registration() });
  assert.equal(res.status, 429);
});
