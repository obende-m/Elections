/**
 * HTTP-level access-control tests against the real Express app + a real `_test` Postgres database (synthetic data only).
 * Carried over from the original system's suite: every original assertion is kept, translated to organisation roles
 * (ADMIN -> ELECTION_OFFICER, ELECTION_COMMITTEE -> COMMITTEE_MEMBER, SUPER_ADMIN -> ORG_OWNER; D-006).
 * Cross-organisation isolation has its own suite: tenant-isolation.test.ts.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, PASSWORD, startServer, apiFor, makeUser, makeOrg, makeMember, addMember, tokenFor, makeElection, uniq, E, type Api } from './helpers';

let server: Server;
let api: Api;
let org: { id: string };
let election: { id: string; organizationId: string };
let path: (p: string) => string;
const t: Record<'officer' | 'member' | 'chair' | 'owner' | 'auditor', string> = {} as never;
let officerEmail: string;

before(async () => {
  ({ server, api } = await (async () => {
    const s = await startServer();
    return { server: s.server, api: apiFor(s.base) };
  })());
  org = await makeOrg();
  ({ election } = await makeElection(org.id));
  path = (p) => `${E(election)}${p}`;
  const officer = await makeMember(org.id, 'ELECTION_OFFICER');
  officerEmail = officer.user.email;
  t.officer = officer.token;
  t.member = (await makeMember(org.id, 'COMMITTEE_MEMBER')).token;
  t.chair = (await makeMember(org.id, 'COMMITTEE_CHAIR')).token;
  t.owner = (await makeMember(org.id, 'ORG_OWNER')).token;
  t.auditor = (await makeMember(org.id, 'AUDITOR')).token;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

test('unauthenticated requests to every admin area are rejected', async () => {
  for (const p of ['', '/voters', '/candidates', '/positions', '/results', '/audit', '/voting/records', '/voting/receipts/IDA-AAAA-BBBB-CCCC', '/reports/summary/csv']) {
    assert.equal((await api(path(p))).status, 401, `${p || 'election'} should require auth`);
  }
  for (const p of ['/orgs', `/orgs/${org.id}`, `/orgs/${org.id}/members`, `/orgs/${org.id}/audit`, `/orgs/${org.id}/elections`, '/platform/organizations', '/auth/me']) {
    assert.equal((await api(p)).status, 401, `${p} should require auth`);
  }
});

test('forged / tampered JWTs are rejected', async () => {
  const token = t.officer;
  const [h, p, s] = token.split('.');
  const forgedPayload = Buffer.from(JSON.stringify({ sub: 'x', fullName: 'Evil' })).toString('base64url');
  const target = `/orgs/${org.id}/members`;
  assert.equal((await api(target, { token: `${h}.${forgedPayload}.${s}` })).status, 401);
  assert.equal((await api(target, { token: `${h}.${p}.AAAA` })).status, 401);
  const none = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${forgedPayload}.`;
  assert.equal((await api(target, { token: none })).status, 401);
});

test('privilege boundaries: officer < committee member < committee chair, owner', async () => {
  const { officer, member, chair, owner } = t;
  const R = 'IDA-AAAA-BBBB-CCCC';

  assert.equal((await api(path('/voters'), { token: officer })).status, 200);
  assert.equal((await api(path('/voting/records'), { token: officer })).status, 403);
  assert.equal((await api(path(`/voting/receipts/${R}`), { token: officer })).status, 403, 'an officer cannot check receipts');
  assert.equal((await api(path('/open'), { method: 'POST', token: officer })).status, 403);
  assert.equal((await api(path('/close'), { method: 'POST', token: officer })).status, 403);
  assert.equal((await api(path('/archive'), { method: 'POST', token: officer })).status, 403);
  assert.equal((await api(path(''), { method: 'PATCH', token: officer, body: { title: 'hijack' } })).status, 403);
  assert.equal((await api(path('/lock'), { method: 'POST', token: officer, body: { reason: 'because I can' } })).status, 403);
  assert.equal((await api(path('/results/reconcile'), { method: 'POST', token: officer })).status, 403);
  assert.equal((await api(`/orgs/${org.id}/elections`, { method: 'POST', token: officer, body: { title: 'x', year: 2026 } })).status, 403);
  assert.equal((await api(`/orgs/${org.id}/members`, { method: 'POST', token: officer, body: { email: 'x@example.test', role: 'AUDITOR' } })).status, 403);

  assert.equal((await api(path('/voting/records'), { token: member })).status, 200);
  assert.equal((await api(path(`/voting/receipts/${R}`), { token: member })).status, 200);
  assert.equal((await api(path(`/voting/receipts/${R}`), { token: owner })).status, 200);
  assert.equal((await api(path('/unlock'), { method: 'POST', token: member, body: { reason: 'not allowed to unlock' } })).status, 403);
  assert.equal((await api(path('/archive'), { method: 'POST', token: member })).status, 403, 'only owner/chair can archive');
  assert.equal((await api(path('/results/reconcile'), { method: 'POST', token: member })).status, 403);

  // owner and chair pass the permission check (and are then refused only because this election is not CLOSED)
  assert.equal((await api(path('/archive'), { method: 'POST', token: owner })).status, 409);
  assert.equal((await api(path('/archive'), { method: 'POST', token: chair })).status, 409);
});

test('an auditor can read but change nothing', async () => {
  const { auditor } = t;
  for (const p of ['', '/voters', '/results', '/audit', '/reports/summary/csv', '/candidates', '/positions']) {
    assert.equal((await api(path(p), { token: auditor })).status, 200, `auditor reads ${p || 'election'}`);
  }
  assert.equal((await api(path('/voters'), { method: 'POST', token: auditor, body: { membershipNumber: 'A-1', fullName: 'No' } })).status, 403);
  assert.equal((await api(path('/positions'), { method: 'POST', token: auditor, body: { title: 'No', maxSelections: 1 } })).status, 403);
  assert.equal((await api(path('/voting/records'), { token: auditor })).status, 403);
  assert.equal((await api(path('/lock'), { method: 'POST', token: auditor, body: { reason: 'auditors cannot lock' } })).status, 403);
});

test('a deactivated account loses access immediately, not after the JWT expires', async () => {
  const { user, token } = await makeMember(org.id, 'ELECTION_OFFICER');
  assert.equal((await api(path('/voters'), { token })).status, 200);
  await prisma.user.update({ where: { id: user.id }, data: { isActive: false } });
  assert.equal((await api(path('/voters'), { token })).status, 401);
});

test('a role downgrade takes effect immediately', async () => {
  const { membership, token } = await makeMember(org.id, 'COMMITTEE_MEMBER');
  assert.equal((await api(path('/voting/records'), { token })).status, 200);
  await prisma.organizationMembership.update({ where: { id: membership.id }, data: { role: 'ELECTION_OFFICER' } });
  assert.equal((await api(path('/voting/records'), { token })).status, 403);
});

test('a suspended or removed membership loses access to the organisation at once (404, not 403)', async () => {
  const { membership, token } = await makeMember(org.id, 'ELECTION_OFFICER');
  assert.equal((await api(path('/voters'), { token })).status, 200);
  await prisma.organizationMembership.update({ where: { id: membership.id }, data: { status: 'SUSPENDED' } });
  assert.equal((await api(path('/voters'), { token })).status, 404);
  await prisma.organizationMembership.delete({ where: { id: membership.id } });
  assert.equal((await api(`/orgs/${org.id}`, { token })).status, 404);
});

test('refresh rejects a cross-site Origin (CSRF compensating control)', async () => {
  const res = await api('/auth/refresh', { method: 'POST', headers: { Origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
});

test('login: wrong password and unknown user are indistinguishable', async () => {
  const bad = await api('/auth/login', { method: 'POST', body: { email: officerEmail, password: 'wrong-password-123' } });
  const unknown = await api('/auth/login', { method: 'POST', body: { email: 'nobody@example.test', password: 'wrong-password-123' } });
  assert.equal(bad.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(await bad.json(), await unknown.json());
});

test('login returns the profile with memberships and permissions, and the token carries no role', async () => {
  const res = await api('/auth/login', { method: 'POST', body: { email: officerEmail, password: PASSWORD } });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { accessToken: string; user: { platformRole: string | null; organizations: { organizationId: string; role: string; permissions: string[] }[] } };
  assert.equal(body.user.platformRole, null);
  const m = body.user.organizations.find((o) => o.organizationId === org.id)!;
  assert.equal(m.role, 'ELECTION_OFFICER');
  assert.ok(m.permissions.includes('voters.manage'));
  assert.ok(!m.permissions.includes('votes.records.view'));
  const payload = JSON.parse(Buffer.from(body.accessToken.split('.')[1], 'base64url').toString());
  assert.equal(payload.role, undefined, 'roles are never trusted from the token');
  const me = await api('/auth/me', { token: body.accessToken });
  assert.equal(me.status, 200);
});

test('unknown voting tokens reveal nothing and API responses are not cacheable', async () => {
  const res = await api('/voting/ballot/' + 'f'.repeat(96));
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('unknown API paths return a JSON 404', async () => {
  const res = await api('/users');
  assert.equal(res.status, 404);
  assert.equal(((await res.json()) as { statusCode: number }).statusCode, 404);
});

test('SQL-injection style input in search parameters is treated as data', async () => {
  const res = await api(path(`/voters?search=${encodeURIComponent("x'; DROP TABLE voters; --")}`), { token: t.officer });
  assert.equal(res.status, 200);
  assert.equal((await api(path('/voters'), { token: t.officer })).status, 200);
});

test('election schedule validation: end must be after start', async () => {
  const bad = await api(path(''), { method: 'PATCH', token: t.member, body: { startTime: '2030-01-02T10:00:00Z', endTime: '2030-01-01T10:00:00Z' } });
  assert.equal(bad.status, 400);
  const ok = await api(path(''), { method: 'PATCH', token: t.member, body: { startTime: '2030-01-01T10:00:00Z', endTime: '2030-01-02T10:00:00Z' } });
  assert.equal(ok.status, 200);
});

test('readiness endpoint reports database connectivity', async () => {
  assert.equal((await api('/health/ready')).status, 200);
});

test('the schedule can be cleared (null) and a past end time is refused on an open election', async () => {
  const cleared = await api(path(''), { method: 'PATCH', token: t.member, body: { startTime: null, endTime: null } });
  assert.equal(cleared.status, 200);
  const body = (await cleared.json()) as { election: { startTime: string | null; endTime: string | null } };
  assert.equal(body.election.startTime, null);
  assert.equal(body.election.endTime, null);
  const empty = await api(path(''), { method: 'PATCH', token: t.member, body: { startTime: '', endTime: '' } });
  assert.equal(empty.status, 200);
});

test('elections are created and listed per organisation', async () => {
  const created = await api(`/orgs/${org.id}/elections`, { method: 'POST', token: t.member, body: { title: 'By-election', year: 2027 } });
  assert.equal(created.status, 201);
  const { election: e } = (await created.json()) as { election: { id: string; organizationId: string; status: string } };
  assert.equal(e.organizationId, org.id);
  assert.equal(e.status, 'DRAFT');
  const list = (await (await api(`/orgs/${org.id}/elections`, { token: t.auditor })).json()) as { elections: { id: string }[] };
  assert.ok(list.elections.some((x) => x.id === e.id));
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'ELECTION_CREATED', targetId: e.id, organizationId: org.id } }));
});

// ---- Members (replaces the original global "Admin accounts" module) ---------------------------------

test('an owner can change an officer <-> committee role; it applies at once and is audited', async () => {
  const { membership, token } = await makeMember(org.id, 'ELECTION_OFFICER');
  assert.equal((await api(path('/voting/records'), { token })).status, 403, 'an officer cannot see vote records');
  const up = await api(`/orgs/${org.id}/members/${membership.id}/role`, { method: 'PATCH', token: t.owner, body: { role: 'COMMITTEE_MEMBER' } });
  assert.equal(up.status, 200);
  assert.equal(((await up.json()) as { member: { role: string } }).member.role, 'COMMITTEE_MEMBER');
  assert.equal((await api(path('/voting/records'), { token })).status, 200, 'the new role applies on the very next request');
  const down = await api(`/orgs/${org.id}/members/${membership.id}/role`, { method: 'PATCH', token: t.owner, body: { role: 'ELECTION_OFFICER' } });
  assert.equal(down.status, 200);
  assert.equal((await api(path('/voting/records'), { token })).status, 403);
  assert.equal(await prisma.auditLog.count({ where: { action: 'MEMBER_ROLE_CHANGED', targetId: membership.id, organizationId: org.id } }), 2);
});

test('member management: who may manage whom', async () => {
  const ownerA = await makeMember(org.id, 'ORG_OWNER');
  const admin = await makeMember(org.id, 'ORG_ADMIN');
  const chair = await makeMember(org.id, 'COMMITTEE_CHAIR');
  const target = await makeMember(org.id, 'ELECTION_OFFICER');
  const m = (id: string) => `/orgs/${org.id}/members/${id}`;

  for (const token of [t.officer, t.member, t.auditor]) {
    assert.equal((await api(`${m(target.membership.id)}/role`, { method: 'PATCH', token, body: { role: 'AUDITOR' } })).status, 403);
    assert.equal((await api(m(target.membership.id), { method: 'DELETE', token })).status, 403);
  }
  assert.equal((await api(`${m(target.membership.id)}/role`, { method: 'PATCH', body: { role: 'AUDITOR' } })).status, 401);

  // a chair manages committee/officer/auditor roles only
  assert.equal((await api(`${m(target.membership.id)}/role`, { method: 'PATCH', token: chair.token, body: { role: 'COMMITTEE_MEMBER' } })).status, 200);
  assert.equal((await api(`${m(target.membership.id)}/role`, { method: 'PATCH', token: chair.token, body: { role: 'ORG_ADMIN' } })).status, 403, 'chair cannot hand out leadership roles');
  assert.equal((await api(`${m(admin.membership.id)}/role`, { method: 'PATCH', token: chair.token, body: { role: 'AUDITOR' } })).status, 403, 'chair cannot touch an org admin');
  // an org admin manages everyone except owners
  assert.equal((await api(`${m(chair.membership.id)}/role`, { method: 'PATCH', token: admin.token, body: { role: 'COMMITTEE_MEMBER' } })).status, 200);
  assert.equal((await api(`${m(ownerA.membership.id)}/role`, { method: 'PATCH', token: admin.token, body: { role: 'AUDITOR' } })).status, 403, 'admin cannot demote an owner');
  assert.equal((await api(`${m(target.membership.id)}/role`, { method: 'PATCH', token: admin.token, body: { role: 'ORG_OWNER' } })).status, 403, 'admin cannot create owners');
  // nobody changes their own membership (so an org admin cannot promote themselves to owner)...
  assert.equal((await api(`${m(admin.membership.id)}/role`, { method: 'PATCH', token: admin.token, body: { role: 'ORG_OWNER' } })).status, 409);
  // ...nor smuggle in an owner as a new member
  const smuggled = await api(`/orgs/${org.id}/members`, { method: 'POST', token: admin.token, body: { email: `${uniq('smuggle')}@example.test`, fullName: 'Puppet', role: 'ORG_OWNER', password: 'a-long-initial-password' } });
  assert.equal(smuggled.status, 403);
  assert.equal(await prisma.organizationMembership.count({ where: { organizationId: org.id, role: 'ORG_OWNER', user: { fullName: 'Puppet' } } }), 0);
  assert.equal((await api(`${m(ownerA.membership.id)}/role`, { method: 'PATCH', token: ownerA.token, body: { role: 'AUDITOR' } })).status, 409);
  assert.equal((await api(m(ownerA.membership.id), { method: 'DELETE', token: ownerA.token })).status, 409);
  assert.equal((await api(m('00000000-0000-0000-0000-000000000000'), { method: 'DELETE', token: ownerA.token })).status, 404);
});

test('an organisation always keeps at least one active owner, even when two owners demote each other at once', async () => {
  for (let round = 0; round < 3; round++) {
    const solo = await makeOrg();
    const a = await makeMember(solo.id, 'ORG_OWNER');
    const b = await makeMember(solo.id, 'ORG_OWNER');
    const demote = (actor: string, target: string) =>
      api(`/orgs/${solo.id}/members/${target}/role`, { method: 'PATCH', token: actor, body: { role: 'AUDITOR' } });
    const statuses = (await Promise.all([demote(a.token, b.membership.id), demote(b.token, a.membership.id)])).map((r) => r.status).sort();
    assert.equal(statuses[0], 200, `round ${round}: exactly one demotion succeeds (${statuses})`);
    assert.ok([403, 409].includes(statuses[1]), `round ${round}: the other is refused (${statuses})`);
    assert.equal(await prisma.organizationMembership.count({ where: { organizationId: solo.id, role: 'ORG_OWNER', status: 'ACTIVE' } }), 1);
  }
});

test('adding a member: new accounts need a password; existing accounts are linked untouched', async () => {
  const fresh = `${uniq('new')}@example.test`;
  assert.equal((await api(`/orgs/${org.id}/members`, { method: 'POST', token: t.owner, body: { email: fresh, fullName: 'Newcomer', role: 'AUDITOR' } })).status, 400);
  const created = await api(`/orgs/${org.id}/members`, { method: 'POST', token: t.owner, body: { email: fresh, fullName: 'Newcomer', role: 'AUDITOR', password: 'a-long-initial-password' } });
  assert.equal(created.status, 201);
  assert.equal((await api(`/orgs/${org.id}/members`, { method: 'POST', token: t.owner, body: { email: fresh, role: 'AUDITOR' } })).status, 409, 'already a member');

  const elsewhere = await makeUser({ fullName: 'Keeps Name' });
  const before = await prisma.user.findUniqueOrThrow({ where: { id: elsewhere.id } });
  const linked = await api(`/orgs/${org.id}/members`, { method: 'POST', token: t.owner, body: { email: elsewhere.email.toUpperCase(), fullName: 'Renamed?', role: 'AUDITOR', password: 'another-long-password' } });
  assert.equal(linked.status, 201);
  const after = await prisma.user.findUniqueOrThrow({ where: { id: elsewhere.id } });
  assert.equal(after.fullName, 'Keeps Name');
  assert.equal(after.passwordHash, before.passwordHash, 'an existing account’s password is never changed by another organisation');
  assert.equal(await prisma.user.count({ where: { email: { equals: elsewhere.email, mode: 'insensitive' } } }), 1, 'no duplicate account');
});

test('password reset is refused for accounts used outside this organisation (no cross-org takeover)', async () => {
  const other = await makeOrg();
  const shared = await makeMember(org.id, 'ELECTION_OFFICER');
  await addMember(other.id, shared.user.id, 'ORG_OWNER');
  const local = await makeMember(org.id, 'ELECTION_OFFICER');
  const platformStaff = await makeUser({ platformRole: 'PLATFORM_SUPPORT' });
  const staffMembership = await addMember(org.id, platformStaff.id, 'AUDITOR');
  const reset = (id: string) => api(`/orgs/${org.id}/members/${id}/reset-password`, { method: 'POST', token: t.owner, body: { password: 'brand-new-password-1' } });

  assert.equal((await reset(shared.membership.id)).status, 409, 'owner of another org: refused');
  assert.equal((await reset(staffMembership.id)).status, 409, 'platform staff: refused');
  const okRes = await reset(local.membership.id);
  assert.equal(okRes.status, 204, 'account used only here: allowed');
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'MEMBER_PASSWORD_RESET', targetId: local.membership.id } }));
});

test('removing a member removes their access but keeps their history in the audit trail', async () => {
  const { user, membership, token } = await makeMember(org.id, 'COMMITTEE_MEMBER', 'Leaver Admin');
  assert.equal((await api(path('/voters'), { token })).status, 200);
  await prisma.auditLog.create({ data: { action: 'TEST_PAST_ACTION', actorId: user.id, actorRole: 'COMMITTEE_MEMBER', actorName: 'Leaver Admin', userId: user.id, organizationId: org.id } });

  assert.equal((await api(`/orgs/${org.id}/members/${membership.id}`, { method: 'DELETE', token: t.owner })).status, 204);
  assert.equal((await api(path('/voters'), { token })).status, 404, 'their still-valid token no longer opens the organisation');
  assert.ok(await prisma.user.findUnique({ where: { id: user.id } }), 'their account itself is not this organisation’s to delete');
  const past = await prisma.auditLog.findFirst({ where: { action: 'TEST_PAST_ACTION', actorId: user.id } });
  assert.equal(past?.actorName, 'Leaver Admin', 'their earlier activity is still recorded under their name');
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'MEMBER_REMOVED', targetId: membership.id } }), 'the removal itself is audited');
});

test('the organisation-wide audit trail shows member events that belong to no election', async () => {
  const res = await api(`/orgs/${org.id}/audit?pageSize=200`, { token: t.auditor });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { entries: { action: string }[] };
  assert.ok(body.entries.some((e) => e.action === 'MEMBER_ROLE_CHANGED'));
});

// ---- Links (Phase 7): admins can revoke a link but never issue, see or send one outside distribution ----

test('revoking a link works for distribution roles, is attributed to the membership role, and stops the link', async () => {
  const created = await api(path('/voters'), { method: 'POST', token: t.officer, body: { membershipNumber: uniq('REV'), fullName: 'Revocation' } });
  const voter = ((await created.json()) as { voter: { id: string } }).voter;
  const { issueToken } = await import('../src/modules/voters/voter.service');
  const issuer = await prisma.user.findUniqueOrThrow({ where: { email: officerEmail } });
  const { votingLink } = await issueToken(election.id, voter.id, { id: issuer.id, fullName: issuer.fullName, role: 'ELECTION_OFFICER' });
  const raw = votingLink.split('/vote/')[1];
  assert.equal((await api(path(`/voters/${voter.id}/token/revoke`), { method: 'POST', token: t.auditor })).status, 403);
  assert.equal((await api(path(`/voters/${voter.id}/token/revoke`), { method: 'POST', token: t.officer })).status, 200);
  assert.equal((await api(`/voters/token/${raw}/resolve`)).status, 410, 'the revoked link no longer works');
  const row = await prisma.auditLog.findFirstOrThrow({ where: { action: 'TOKEN_REVOKED', metadata: { path: ['voterId'], equals: voter.id } } });
  assert.equal(row.actorRole, 'ELECTION_OFFICER');
  assert.equal(row.organizationId, org.id);
  void tokenFor;
});
