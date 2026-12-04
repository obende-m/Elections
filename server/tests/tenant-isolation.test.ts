/**
 * Cross-organisation isolation over HTTP (brief Phase 16; docs/TENANT_SECURITY.md L4/L5).
 * Two fully populated organisations. Everything Org A's most privileged member tries against Org B
 * must fail with 404 (never 403, which would confirm the resource exists), and no list, report,
 * receipt or audit view may ever contain Org B's data. Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeUser, addMember, tokenFor, makeElection, makeVoter, E, uniq, type Api } from './helpers';
import * as voterService from '../src/modules/voters/voter.service';
import * as votingService from '../src/modules/voting/voting.service';

let server: Server;
let api: Api;

type World = Awaited<ReturnType<typeof buildOrg>>;
let A: World;
let B: World;

async function buildOrg(label: string) {
  const org = await makeOrg({ name: `Tenant ${label}` });
  const owner = await makeMember(org.id, 'ORG_OWNER', `Owner ${label}`);
  const { election, position, candidates } = await makeElection(org.id, { status: 'ACTIVE', title: `Election ${label}` });
  const voter = await makeVoter(election, `Voter ${label}`);
  const actor = { id: owner.user.id, fullName: owner.user.fullName, role: 'ORG_OWNER' };
  const { votingLink } = await voterService.issueToken(election.id, voter.id, actor);
  const rawToken = votingLink.split('/vote/')[1];
  // A second voter who votes, so there is a real receipt in this organisation.
  const votingVoter = await makeVoter(election, `Ballot ${label}`);
  const second = await voterService.issueToken(election.id, votingVoter.id, actor);
  const { referenceNumber } = await votingService.castVote(second.votingLink.split('/vote/')[1], {
    selections: [{ positionId: position.id, candidateIds: [candidates[0].id] }],
  });
  return { org, owner, election, position, candidates, voter, rawToken, referenceNumber };
}

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  A = await buildOrg('A');
  B = await buildOrg('B');
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

test('Org A’s owner gets 404 for every Org B area (organisation, members, audit, elections)', async () => {
  const tok = A.owner.token;
  for (const p of [`/orgs/${B.org.id}`, `/orgs/${B.org.id}/members`, `/orgs/${B.org.id}/audit`, `/orgs/${B.org.id}/elections`]) {
    assert.equal((await api(p, { token: tok })).status, 404, p);
  }
  assert.equal((await api(`/orgs/${B.org.id}`, { method: 'PATCH', token: tok, body: { name: 'Hijacked' } })).status, 404);
  assert.equal((await api(`/orgs/${B.org.id}/members`, { method: 'POST', token: tok, body: { email: 'x@example.test', role: 'ORG_OWNER', password: 'a-long-password-123' } })).status, 404);
  assert.equal((await api(`/orgs/${B.org.id}/elections`, { method: 'POST', token: tok, body: { title: 'Rogue', year: 2026 } })).status, 404);
});

test('Org A cannot reach Org B’s voters, elections, candidates, positions, results, reports, distribution or vote records', async () => {
  const tok = A.owner.token;
  const b = E(B.election);
  const reads = ['', '/voters', `/voters/${B.voter.id}`, '/voters/export', '/distribution/channels', '/distribution/campaigns', '/candidates', '/positions', '/results', '/audit', '/voting/records', `/voting/receipts/${B.referenceNumber}`];
  for (const p of reads) assert.equal((await api(`${b}${p}`, { token: tok })).status, 404, `GET ${p || 'election'}`);
  for (const type of ['summary', 'positions', 'participation', 'audit']) {
    for (const fmt of ['pdf', 'xlsx', 'csv']) assert.equal((await api(`${b}/reports/${type}/${fmt}`, { token: tok })).status, 404, `report ${type}.${fmt}`);
  }
  const writes: [string, string, unknown?][] = [
    ['PATCH', '', { title: 'Hijacked' }],
    ['POST', '/open'], ['POST', '/pause'], ['POST', '/close'], ['POST', '/lock', { reason: 'cross tenant' }], ['POST', '/unlock', { reason: 'cross tenant unlock' }], ['POST', '/archive'],
    ['POST', '/voters', { membershipNumber: 'X-1', fullName: 'Injected' }],
    ['PATCH', `/voters/${B.voter.id}`, { fullName: 'Renamed' }],
    ['DELETE', `/voters/${B.voter.id}`],
    ['POST', `/voters/${B.voter.id}/token/revoke`],
    ['POST', '/distribution/campaigns', { audience: 'SELECTED', voterIds: [B.voter.id], channels: ['SMS'] }], ['POST', '/distribution/preview', { audience: 'NOT_SENT', channels: ['SMS'] }],
    ['POST', '/candidates', { positionId: B.position.id, name: 'Injected' }],
    ['PATCH', `/candidates/${B.candidates[0].id}`, { name: 'Renamed' }],
    ['DELETE', `/candidates/${B.candidates[1].id}`],
    ['POST', '/positions', { title: 'Injected', maxSelections: 1 }],
    ['PATCH', `/positions/${B.position.id}`, { title: 'Renamed' }],
    ['POST', '/results/reconcile'],
  ];
  for (const [method, p, body] of writes) {
    assert.equal((await api(`${b}${p}`, { method, token: tok, body })).status, 404, `${method} ${p || 'election'}`);
  }
  // Nothing in Org B changed.
  assert.equal((await prisma.election.findUniqueOrThrow({ where: { id: B.election.id } })).title, 'Election B');
  assert.equal((await prisma.voter.findUniqueOrThrow({ where: { id: B.voter.id } })).fullName, 'Voter B');
  assert.equal(await prisma.votingToken.count({ where: { voterId: B.voter.id, status: 'ISSUED' } }), 1, 'B’s live link untouched');
});

test('Org B’s election id under Org A’s own organisation path is still 404', async () => {
  const p = `/orgs/${A.org.id}/elections/${B.election.id}`;
  for (const sub of ['', '/voters', '/results', '/reports/summary/csv', '/audit']) {
    assert.equal((await api(`${p}${sub}`, { token: A.owner.token })).status, 404, sub || 'election');
  }
});

test('Org B’s record ids inside Org A’s own election paths are refused', async () => {
  const a = E(A.election);
  const tok = A.owner.token;
  assert.equal((await api(`${a}/voters/${B.voter.id}`, { token: tok })).status, 404);
  assert.equal((await api(`${a}/voters/${B.voter.id}`, { method: 'PATCH', token: tok, body: { fullName: 'Renamed' } })).status, 404);
  assert.equal((await api(`${a}/voters/${B.voter.id}/token/revoke`, { method: 'POST', token: tok })).status, 404);
  assert.equal((await api(`${a}/candidates/${B.candidates[0].id}`, { method: 'PATCH', token: tok, body: { name: 'Renamed' } })).status, 404);
  assert.equal((await api(`${a}/positions/${B.position.id}`, { method: 'DELETE', token: tok })).status, 404);
  // A candidate in A's election cannot be attached to B's position.
  const res = await api(`${a}/candidates`, { method: 'POST', token: tok, body: { positionId: B.position.id, name: 'Smuggled' } });
  assert.ok(res.status === 400 || res.status === 404 || res.status === 409, `got ${res.status}`);
  assert.equal(await prisma.candidate.count({ where: { name: 'Smuggled' } }), 0);
});

test('lists never contain another organisation’s rows', async () => {
  const a = E(A.election);
  const voters = (await (await api(`${a}/voters?pageSize=200`, { token: A.owner.token })).json()) as { voters: { id: string; organizationId: string }[] };
  assert.ok(voters.voters.length >= 2);
  assert.ok(voters.voters.every((v) => v.organizationId === A.org.id));
  const orgs = (await (await api('/orgs', { token: A.owner.token })).json()) as { organizations: { organizationId: string }[] };
  assert.deepEqual(orgs.organizations.map((o) => o.organizationId), [A.org.id]);
  const elections = (await (await api(`/orgs/${A.org.id}/elections`, { token: A.owner.token })).json()) as { elections: { id: string }[] };
  assert.ok(!elections.elections.some((e) => e.id === B.election.id));
  const exportCsv = await (await api(`${a}/voters/export`, { token: A.owner.token })).text();
  assert.ok(!exportCsv.includes('Voter B') && !exportCsv.includes('Ballot B'));
  const results = await (await api(`${a}/results`, { token: A.owner.token })).text();
  assert.ok(!results.includes('Election B'));
});

test('a receipt from another organisation (or another election) is "not found" in your election', async () => {
  const check = async (election: { id: string; organizationId: string }, tok: string, ref: string) =>
    ((await (await api(`${E(election)}/voting/receipts/${ref}`, { token: tok })).json()) as { found: boolean; voter?: unknown });
  const own = await check(A.election, A.owner.token, A.referenceNumber);
  assert.equal(own.found, true);
  const foreign = await check(A.election, A.owner.token, B.referenceNumber);
  assert.equal(foreign.found, false);
  assert.equal(foreign.voter, undefined, 'nothing about the foreign voter is revealed');
  const { election: sibling } = await makeElection(A.org.id);
  assert.equal((await check(sibling, A.owner.token, A.referenceNumber)).found, false, 'receipts are scoped to one election');
});

test('the organisation audit trail contains only that organisation’s events', async () => {
  const body = (await (await api(`/orgs/${A.org.id}/audit?pageSize=200`, { token: A.owner.token })).json()) as { entries: { targetId: string | null }[] };
  const bIds = new Set([B.org.id, B.election.id, B.voter.id, B.position.id, ...B.candidates.map((c) => c.id)]);
  assert.ok(body.entries.length > 0);
  assert.ok(!body.entries.some((e) => e.targetId && bIds.has(e.targetId)));
  const rows = await prisma.auditLog.findMany({ where: { electionId: A.election.id } });
  assert.ok(rows.every((r) => r.organizationId === A.org.id));
});

test('one person, two organisations, different powers in each', async () => {
  const person = await makeUser({ fullName: 'Two Hats' });
  await addMember(A.org.id, person.id, 'ELECTION_OFFICER');
  await addMember(B.org.id, person.id, 'AUDITOR');
  const tok = tokenFor(person);
  const create = (w: World) => api(`${E(w.election)}/voters`, { method: 'POST', token: tok, body: { membershipNumber: uniq('TH'), fullName: 'Two Hats Voter' } });
  assert.equal((await create(A)).status, 201, 'officer in A may add voters');
  assert.equal((await create(B)).status, 403, 'auditor in B may not');
  assert.equal((await api(`${E(B.election)}/voters`, { token: tok })).status, 200, 'but may read B');
  const me = (await (await api('/auth/me', { token: tok })).json()) as { user: { organizations: { organizationId: string; role: string }[] } };
  assert.deepEqual(me.user.organizations.map((o) => o.role).sort(), ['AUDITOR', 'ELECTION_OFFICER']);
});

test('platform roles and organisation roles stay separate', async () => {
  const platformAdmin = await makeUser({ platformRole: 'PLATFORM_SUPER_ADMIN', fullName: 'Platform Boss' });
  const pTok = tokenFor(platformAdmin);
  // A platform super admin has NO organisation access without a membership...
  for (const p of [`/orgs/${A.org.id}`, `${E(A.election)}/voters`, `${E(A.election)}/voting/records`, `${E(A.election)}/results`]) {
    assert.equal((await api(p, { token: pTok })).status, 404, `platform admin -> ${p}`);
  }
  // ...but can see organisations as the platform sees them: counts, never election data.
  const list = await api('/platform/organizations', { token: pTok });
  assert.equal(list.status, 200);
  const text = await list.text();
  assert.ok(text.includes(A.org.id));
  for (const leak of ['Voter A', 'Ballot A', A.referenceNumber, 'Alpha', A.voter.id]) assert.ok(!text.includes(leak), `platform list leaks ${leak}`);

  // An organisation owner is not a platform admin.
  assert.equal((await api('/platform/organizations', { token: A.owner.token })).status, 403);
  assert.equal((await api('/platform/organizations', { method: 'POST', token: A.owner.token, body: {} })).status, 403);
  // Support staff may look but not change.
  const support = tokenFor(await makeUser({ platformRole: 'PLATFORM_SUPPORT' }));
  assert.equal((await api('/platform/organizations', { token: support })).status, 200);
  assert.equal((await api(`/platform/organizations/${B.org.id}/status`, { method: 'POST', token: support, body: { status: 'SUSPENDED', reason: 'x' } })).status, 403);
});

test('platform creates an organisation with its owner; reserved and duplicate identifiers are refused', async () => {
  const pTok = tokenFor(await makeUser({ platformRole: 'PLATFORM_ADMIN' }));
  const slug = uniq('school').toLowerCase();
  const ownerEmail = `${uniq('owner')}@example.test`;
  const res = await api('/platform/organizations', {
    method: 'POST',
    token: pTok,
    body: { name: 'Hill School', slug, type: 'SCHOOL', timezone: 'Africa/Lagos', owner: { email: ownerEmail, fullName: 'Head Teacher', password: 'a-long-initial-password' } },
  });
  assert.equal(res.status, 201);
  const { organization } = (await res.json()) as { organization: { id: string; status: string } };
  assert.equal(organization.status, 'ACTIVE');
  const owner = await prisma.user.findUniqueOrThrow({ where: { email: ownerEmail } });
  assert.equal(owner.platformRole, null, 'an organisation owner is not platform staff');
  const membership = await prisma.organizationMembership.findUniqueOrThrow({ where: { userId_organizationId: { userId: owner.id, organizationId: organization.id } } });
  assert.equal(membership.role, 'ORG_OWNER');
  assert.equal((await api(`/orgs/${organization.id}`, { token: tokenFor(owner) })).status, 200);

  const again = await api('/platform/organizations', { method: 'POST', token: pTok, body: { name: 'Dup', slug, owner: { email: ownerEmail } } });
  assert.equal(again.status, 409);
  const reserved = await api('/platform/organizations', { method: 'POST', token: pTok, body: { name: 'Bad', slug: 'platform', owner: { email: ownerEmail } } });
  assert.equal(reserved.status, 409);
  const badSlug = await api('/platform/organizations', { method: 'POST', token: pTok, body: { name: 'Bad', slug: 'Not A Slug!', owner: { email: ownerEmail } } });
  assert.equal(badSlug.status, 400);
});

test('suspending an organisation freezes its workspace and its elections refuse voters; reactivation restores both', async () => {
  const pTok = tokenFor(await makeUser({ platformRole: 'PLATFORM_ADMIN' }));
  const W = await buildOrg('S');
  assert.equal((await api(`/voting/ballot/${W.rawToken}`)).status, 200, 'voting works while active');

  assert.equal((await api(`/platform/organizations/${W.org.id}/status`, { method: 'POST', token: pTok, body: { status: 'SUSPENDED' } })).status, 400, 'a reason is required');
  assert.equal((await api(`/platform/organizations/${W.org.id}/status`, { method: 'POST', token: pTok, body: { status: 'SUSPENDED', reason: 'Payment dispute' } })).status, 200);

  const profile = await api(`/orgs/${W.org.id}`, { token: W.owner.token });
  assert.equal(profile.status, 200, 'members can still see the profile (and why)');
  assert.equal(((await profile.json()) as { organization: { status: string } }).organization.status, 'SUSPENDED');
  assert.equal((await api(`${E(W.election)}/voters`, { token: W.owner.token })).status, 403);
  assert.equal((await api(`/orgs/${W.org.id}/members`, { token: W.owner.token })).status, 403);
  assert.equal((await api(`/voting/ballot/${W.rawToken}`)).status, 403, 'voting refused');
  assert.equal((await api(`/voters/token/${W.rawToken}/resolve`)).status, 403);
  const denied = await prisma.auditLog.findFirst({ where: { action: 'TOKEN_ACCESS_DENIED', electionId: W.election.id, metadata: { path: ['reason'], equals: 'ORGANIZATION_INACTIVE' } } });
  assert.ok(denied, 'the refusal is audited');
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'ORGANIZATION_SUSPENDED', organizationId: W.org.id } }), 'visible in the org’s own trail');

  assert.equal((await api(`/platform/organizations/${W.org.id}/status`, { method: 'POST', token: pTok, body: { status: 'REJECTED', reason: 'x' } })).status, 409, 'invalid transition');
  assert.equal((await api(`/platform/organizations/${W.org.id}/status`, { method: 'POST', token: pTok, body: { status: 'ACTIVE' } })).status, 200);
  assert.equal((await api(`${E(W.election)}/voters`, { token: W.owner.token })).status, 200);
  assert.equal((await api(`/voting/ballot/${W.rawToken}`)).status, 200);
});

test('a voter’s token only ever opens its own election, whichever organisation it belongs to', async () => {
  const ballotA = (await (await api(`/voting/ballot/${A.rawToken}`)).json()) as { election: { id: string }; positions: { id: string }[] };
  assert.equal(ballotA.election.id, A.election.id);
  // Casting A's token with B's position is refused, and nothing is recorded.
  const res = await api(`/voting/cast/${A.rawToken}`, { method: 'POST', body: { selections: [{ positionId: B.position.id, candidateIds: [B.candidates[0].id] }] } });
  assert.equal(res.status, 400);
  assert.equal(await prisma.vote.count({ where: { voterId: A.voter.id } }), 0);
  assert.equal(await prisma.votingToken.count({ where: { voterId: A.voter.id, status: 'ISSUED' } }), 1, 'the token is still unused');
});
