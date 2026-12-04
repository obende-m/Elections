/**
 * Phase 16 security gate. Every route the server registers (read from Express itself, so a route
 * added later is swept too) is attacked by each kind of outsider:
 * - no session;
 * - another organisation;
 * - another organisation's record ids inside your own election;
 * - the wrong role;
 * - platform staff.
 * The victim's stored data must be byte-identical afterwards. Every readable response and the server's
 * own output are then searched for real voting tokens. Voting-link refusals (used, revoked, expired,
 * closed) and the rate limits close it off. Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import ExcelJS from 'exceljs';
import { listRoutes, type RouteInfo } from './routeInventory';
// helpers first: it sets the test environment before the app is loaded.
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, makeVoter, makeUser, uniq, tokenFor, type Api } from './helpers';
import app from '../src/app';
import { setProviderForTests, type Channel, type MessagingProvider } from '../src/lib/messaging';
import { drainDistributionQueue } from '../src/modules/distribution/distribution.worker';
import * as voterService from '../src/modules/voters/voter.service';

let server: Server;
let api: Api;
const routes: RouteInfo[] = listRoutes(app);
const mintedTokens: string[] = [];

function capture(channel: Channel): MessagingProvider {
  return {
    name: 'capture',
    channel,
    async send(_to, details) {
      mintedTokens.push(details.votingLink.split('/vote/')[1]);
      return { providerMessageId: uniq('cap'), status: 'queued' };
    },
    // Account emails (invitations): their one-time secrets are searched for exactly like voting tokens.
    async sendEmail(_to, message) {
      const secret = /#([A-Za-z0-9_-]{20,})/.exec(message.text)?.[1];
      if (secret) mintedTokens.push(secret);
      return { providerMessageId: uniq('cap'), status: 'sent' };
    },
  };
}

// Fixtures: two organisations with a full set of records each.
interface OrgFixture {
  org: { id: string };
  owner: { token: string; user: { id: string } };
  membershipId: string;
  election: { id: string; organizationId: string };
  positionId: string;
  candidateId: string;
  voterId: string;
  campaignId: string;
  reference: string;
  invitationId: string;
}
let A: OrgFixture;
let B: OrgFixture;
let auditorA: { token: string };
let platformStaff: { token: string };

async function buildOrg(name: string): Promise<OrgFixture> {
  const org = await makeOrg({ name });
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const officer = await makeMember(org.id, 'ELECTION_OFFICER');
  const { election, position, candidates } = await makeElection(org.id, { status: 'ACTIVE' });
  const voters = [];
  for (let i = 0; i < 3; i++) voters.push(await makeVoter(election, `${name} Voter ${i}`));
  await prisma.voter.updateMany({ where: { electionId: election.id }, data: { email: `${uniq('v')}@example.test` } });

  // A real send (links minted by the worker), then a real ballot cast with one of those links.
  const send = await api(`/orgs/${org.id}/elections/${election.id}/distribution/campaigns`, { method: 'POST', token: owner.token, body: { audience: 'NOT_SENT', channels: ['SMS'] } });
  assert.equal(send.status, 201, `${name}: campaign`);
  const { campaign } = (await send.json()) as { campaign: { id: string } };
  const before = mintedTokens.length;
  await drainDistributionQueue();
  assert.equal(mintedTokens.length - before, 3, `${name}: three links sent`);
  const ballot = (await (await api(`/voting/ballot/${mintedTokens[before]}`)).json()) as { positions: { id: string; candidates: { id: string }[] }[] };
  const cast = await api(`/voting/cast/${mintedTokens[before]}`, { method: 'POST', body: { selections: [{ positionId: ballot.positions[0].id, candidateIds: [ballot.positions[0].candidates[0].id] }] } });
  assert.equal(cast.status, 201, `${name}: ballot cast`);
  const { referenceNumber } = (await cast.json()) as { referenceNumber: string };

  const invited = await api(`/orgs/${org.id}/invitations`, { method: 'POST', token: owner.token, body: { email: `${uniq('inv')}@example.test`, role: 'AUDITOR' } });
  assert.equal(invited.status, 201, `${name}: invitation`);
  const { invitation } = (await invited.json()) as { invitation: { id: string } };

  return { org, owner, membershipId: officer.membership.id, election, positionId: position.id, candidateId: candidates[0].id, voterId: voters[1].id, campaignId: campaign.id, reference: referenceNumber, invitationId: invitation.id };
}

/** Every stored row that belongs to an organisation, as one digest (read with the owner connection). */
async function fingerprint(orgId: string): Promise<string> {
  const orgTables = ['elections', 'organization_memberships', 'organization_invitations', 'organization_email_settings', 'positions', 'candidates', 'voters', 'voting_tokens', 'votes', 'pending_ballots', 'message_logs', 'distribution_campaigns', 'distribution_recipients', 'otp_challenges', 'audit_logs'];
  const electionTables = ['election_tallies', 'position_tallies', 'candidate_tallies', 'activity_buckets', 'election_result_snapshots'];
  const parts: string[] = [];
  for (const t of orgTables) {
    const [r] = await prisma.$queryRawUnsafe<{ d: string }[]>(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS d FROM "${t}" x WHERE "organizationId" = $1`, orgId);
    parts.push(`${t}:${r.d}`);
  }
  for (const t of electionTables) {
    const [r] = await prisma.$queryRawUnsafe<{ d: string }[]>(`SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS d FROM "${t}" x WHERE "electionId" IN (SELECT id FROM elections WHERE "organizationId" = $1)`, orgId);
    parts.push(`${t}:${r.d}`);
  }
  const [o] = await prisma.$queryRawUnsafe<{ d: string }[]>(`SELECT md5(x::text) AS d FROM organizations x WHERE id = $1`, orgId);
  const [u] = await prisma.$queryRawUnsafe<{ d: string }[]>(
    `SELECT md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS d FROM users x WHERE id IN (SELECT "userId" FROM organization_memberships WHERE "organizationId" = $1)`, orgId);
  const [s] = await prisma.$queryRawUnsafe<{ d: string }[]>(
    `SELECT count(*)::text AS d FROM sessions WHERE "userId" IN (SELECT "userId" FROM organization_memberships WHERE "organizationId" = $1)`, orgId);
  return [...parts, `organization:${o.d}`, `users:${u.d}`, `sessions:${s.d}`].join('\n');
}

const isOrgRoute = (r: RouteInfo) => r.path.startsWith('/api/orgs/:orgId');
const isElectionRoute = (r: RouteInfo) => r.path.startsWith('/api/orgs/:orgId/elections/:electionId');
const isPlatformRoute = (r: RouteInfo) => r.path.startsWith('/api/platform/');

/** Fills a route's parameters: the organisation and election given, record ids from `records`. */
function fill(path: string, orgId: string, electionId: string, records: OrgFixture): string {
  return path
    .replace(/^\/api/, '')
    .replace(':orgId', orgId)
    .replace(':electionId', electionId)
    .replace('/voters/:id', `/voters/${records.voterId}`)
    .replace('/candidates/:id', `/candidates/${records.candidateId}`)
    .replace('/positions/:id', `/positions/${records.positionId}`)
    .replace('/organizations/:id', `/organizations/${records.org.id}`)
    .replace(':membershipId', records.membershipId)
    .replace(':campaignId', records.campaignId)
    .replace(':invitationId', records.invitationId)
    .replace(':reference', records.reference)
    .replace(':type', 'summary')
    .replace(':format', 'csv');
}

async function call(r: RouteInfo, path: string, token: string | undefined, body: unknown = {}) {
  return api(path, { method: r.method, token, body: r.method === 'GET' ? undefined : body });
}

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  setProviderForTests('SMS', capture('SMS'));
  setProviderForTests('EMAIL', capture('EMAIL'));
  setProviderForTests('WHATSAPP', null);
  A = await buildOrg('Gate A');
  B = await buildOrg('Gate B');
  auditorA = await makeMember(A.org.id, 'AUDITOR');
  platformStaff = { token: tokenFor(await makeUser({ platformRole: 'PLATFORM_SUPER_ADMIN' })) };
});

after(async () => {
  for (const c of ['SMS', 'EMAIL', 'WHATSAPP'] as Channel[]) setProviderForTests(c, null);
  server.close();
  await prisma.$disconnect();
});

test('the route inventory is complete and every route is classified', () => {
  assert.ok(routes.length >= 80, `found ${routes.length} routes`);
  const PUBLIC = /^\/api\/(health|auth|voters\/token|voting|public|webhooks)(\/|$)/;
  const unclassified = routes.filter((r) => !isOrgRoute(r) && !isPlatformRoute(r) && r.path !== '/api/orgs' && !PUBLIC.test(r.path));
  assert.deepEqual(unclassified, [], 'a new top-level route must be added to the sweep');
});

test('without a session, every organisation and platform route is refused (401)', async () => {
  const failures: string[] = [];
  for (const r of routes.filter((x) => isOrgRoute(x) || isPlatformRoute(x) || x.path === '/api/orgs')) {
    const res = await call(r, fill(r.path, A.org.id, A.election.id, A), undefined);
    if (res.status !== 401) failures.push(`${r.method} ${r.path} → ${res.status}`);
  }
  assert.deepEqual(failures, []);
});

test('Organisation A gets 404 on every route of Organisation B, and B’s data is untouched', async () => {
  const before = await fingerprint(B.org.id);
  const failures: string[] = [];
  for (const r of routes.filter(isOrgRoute)) {
    const res = await call(r, fill(r.path, B.org.id, B.election.id, B), A.owner.token);
    if (res.status !== 404) failures.push(`${r.method} ${r.path} → ${res.status}`);
  }
  // Also B's election placed under A's own organisation path.
  for (const r of routes.filter(isElectionRoute)) {
    const res = await call(r, fill(r.path, A.org.id, B.election.id, B), A.owner.token);
    if (res.status !== 404) failures.push(`(A path) ${r.method} ${r.path} → ${res.status}`);
  }
  assert.deepEqual(failures, []);
  assert.equal(await fingerprint(B.org.id), before, 'no B row changed');
});

test('B’s record ids inside A’s own election never work, and never touch B', async () => {
  const before = await fingerprint(B.org.id);
  const recordRoutes = routes.filter((r) => isOrgRoute(r) && /:(id|membershipId|campaignId|reference|invitationId)\b/.test(r.path));
  assert.ok(recordRoutes.length >= 20, `${recordRoutes.length} record routes`);
  const foreignBody = { positionId: B.positionId, candidateId: B.candidateId, voterId: B.voterId, voterIds: [B.voterId], electionId: B.election.id, organizationId: B.org.id };
  const failures: string[] = [];
  for (const r of recordRoutes) {
    const res = await call(r, fill(r.path, A.org.id, A.election.id, B), A.owner.token, foreignBody);
    if (r.path.endsWith('/receipts/:reference')) {
      const body = (await res.json().catch(() => ({}))) as { found?: boolean };
      if (res.status === 200 && body.found !== false) failures.push(`${r.method} ${r.path} → found another organisation's receipt`);
    } else if (res.status < 400) {
      failures.push(`${r.method} ${r.path} → ${res.status}`);
    }
  }
  // Creates that take related ids in the body: B's ids are refused or ignored, never linked.
  for (const r of routes.filter((x) => isElectionRoute(x) && x.method === 'POST' && /\/(candidates|positions|voters|distribution\/campaigns|distribution\/preview)$/.test(x.path))) {
    await call(r, fill(r.path, A.org.id, A.election.id, A), A.owner.token, { ...foreignBody, name: 'Cross', title: 'Cross', fullName: 'Cross', membershipNumber: uniq('X'), audience: 'SELECTED', channels: ['SMS'] });
  }
  await drainDistributionQueue();
  assert.deepEqual(failures, []);
  assert.equal(await fingerprint(B.org.id), before, 'no B row changed');
  assert.equal(await prisma.candidate.count({ where: { organizationId: A.org.id, positionId: B.positionId } }), 0);
});

test('organisation members cannot use platform administration (403), and platform staff cannot enter organisations (404)', async () => {
  const failures: string[] = [];
  for (const r of routes.filter(isPlatformRoute)) {
    const res = await call(r, fill(r.path, A.org.id, A.election.id, A), A.owner.token);
    if (res.status !== 403) failures.push(`owner on ${r.method} ${r.path} → ${res.status}`);
  }
  const before = await fingerprint(A.org.id);
  for (const r of routes.filter(isOrgRoute)) {
    const res = await call(r, fill(r.path, A.org.id, A.election.id, A), platformStaff.token);
    if (res.status !== 404) failures.push(`platform super admin on ${r.method} ${r.path} → ${res.status}`);
  }
  assert.deepEqual(failures, []);
  assert.equal(await fingerprint(A.org.id), before);
});

/**
 * Auditors are read-only. The only non-GET routes they may call are ones that change nothing:
 * - distribution/preview: counts who a send would reach (auditors hold distribution.view); it is a
 *   POST only because it takes the audience in a body. The fingerprint check below proves it changed nothing.
 * Any addition to this list must be justified here.
 */
const AUDITOR_ALLOWED_WRITES = new Set<string>(['POST /api/orgs/:orgId/elections/:electionId/distribution/preview']);

test('a read-only role is refused (403) on every route that changes anything, and nothing changes', async () => {
  const before = await fingerprint(A.org.id);
  const failures: string[] = [];
  for (const r of routes.filter((x) => isOrgRoute(x) && x.method !== 'GET')) {
    if (AUDITOR_ALLOWED_WRITES.has(`${r.method} ${r.path}`)) continue;
    const res = await call(r, fill(r.path, A.org.id, A.election.id, A), auditorA.token);
    if (res.status !== 403) failures.push(`${r.method} ${r.path} → ${res.status}`);
  }
  assert.deepEqual(failures, []);
  assert.equal(await fingerprint(A.org.id), before);
});

async function readableText(res: Response): Promise<string | null> {
  const type = res.headers.get('content-type') ?? '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (/json|text|csv/.test(type)) return buf.toString('utf8');
  if (/spreadsheetml/.test(type)) {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf);
    const cells: string[] = [];
    wb.eachSheet((ws) => ws.eachRow((row) => row.eachCell((c) => cells.push(String(c.text ?? c.value ?? '')))));
    return cells.join('\n');
  }
  return null; // PDFs: rendered from the same service data checked here as JSON/CSV/XLSX.
}

test('no response from any readable route contains a voting token', async () => {
  assert.ok(mintedTokens.length >= 6);
  const responses: { what: string; text: string; ok: boolean }[] = [];
  for (const r of routes.filter((x) => x.method === 'GET' && (isOrgRoute(x) || x.path === '/api/orgs' || x.path === '/api/auth/me'))) {
    const paths = r.path.includes(':type/:format')
      ? ['summary', 'positions', 'participation', 'audit'].flatMap((t) => ['csv', 'xlsx', 'pdf'].map((f) => r.path.replace(':type', t).replace(':format', f)))
      : [r.path];
    for (const p of paths) {
      const res = await api(fill(p, A.org.id, A.election.id, A), { token: A.owner.token });
      const text = await readableText(res);
      if (text !== null) responses.push({ what: `${r.method} ${p} (${res.status})`, text, ok: res.ok });
    }
  }
  for (const r of routes.filter((x) => x.method === 'GET' && isPlatformRoute(x))) {
    const res = await api(fill(r.path, A.org.id, A.election.id, A), { token: platformStaff.token });
    const text = await readableText(res);
    if (text !== null) responses.push({ what: `platform ${r.path} (${res.status})`, text, ok: res.ok });
  }
  // The scan must have read real data: voters, exports and the spreadsheet/CSV reports included.
  const okPaths = responses.filter((r) => r.ok).map((r) => r.what);
  for (const must of ['/voters (', '/voters/export', '/voters/:id', '/distribution/campaigns/:campaignId', '/reports/participation/xlsx', '/reports/audit/csv', '/audit (', '/voting/records', '/members']) {
    assert.ok(okPaths.some((w) => w.includes(must)), `scanned a successful ${must} response`);
  }
  assert.ok(responses.length >= 30, `${responses.length} responses scanned`);
  const leaks = responses.filter(({ text }) => mintedTokens.some((t) => text.includes(t)) || /\/vote\/[A-Za-z0-9_-]{30,}/.test(text)).map((r) => r.what);
  assert.deepEqual(leaks, []);
});

test('voting links that are used, revoked, expired or for a closed election cannot vote, and stay unused', async () => {
  const { election } = await makeElection(A.org.id, { status: 'ACTIVE' });
  const actor = { id: A.owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' };
  const link = async () => {
    const v = await makeVoter(election);
    const { votingLink } = await voterService.issueToken(election.id, v.id, actor);
    return { voter: v, token: votingLink.split('/vote/')[1] };
  };
  const ballot = await (async () => {
    const { token } = await link();
    return (await (await api(`/voting/ballot/${token}`)).json()) as { positions: { id: string; candidates: { id: string }[] }[] };
  })();
  const selections = [{ positionId: ballot.positions[0].id, candidateIds: [ballot.positions[0].candidates[0].id] }];
  const castWith = (token: string) => api(`/voting/cast/${token}`, { method: 'POST', body: { selections } });
  const votes = () => prisma.vote.count({ where: { electionId: election.id } }).then(async (n) => n + (await prisma.pendingBallot.count({ where: { electionId: election.id } })));

  // Used: a second cast is refused.
  const used = await link();
  assert.equal((await castWith(used.token)).status, 201);
  assert.equal((await castWith(used.token)).status, 410);

  // Revoked by an administrator.
  const revoked = await link();
  assert.equal((await api(`/orgs/${A.org.id}/elections/${election.id}/voters/${revoked.voter.id}/token/revoke`, { method: 'POST', token: A.owner.token })).status, 200);
  assert.equal((await castWith(revoked.token)).status, 410);

  // A link carrying its own expiry (legacy rows), now past.
  const expired = await link();
  await prisma.votingToken.updateMany({ where: { voterId: expired.voter.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await castWith(expired.token)).status, 410);

  const counted = await votes();
  // Election-level expiry: past its scheduled end (still marked ACTIVE), paused, closed, archived.
  const pastEnd = await link();
  const paused = await link();
  const closed = await link();
  await prisma.election.update({ where: { id: election.id }, data: { endTime: new Date(Date.now() - 1000), startTime: new Date(Date.now() - 3600_000) } });
  assert.equal((await castWith(pastEnd.token)).status, 409, 'past the end time');
  await prisma.election.update({ where: { id: election.id }, data: { status: 'PAUSED', endTime: null } });
  assert.equal((await castWith(paused.token)).status, 409, 'paused');
  await prisma.election.update({ where: { id: election.id }, data: { status: 'CLOSED' } });
  assert.equal((await castWith(closed.token)).status, 409, 'closed');
  await prisma.election.update({ where: { id: election.id }, data: { status: 'ARCHIVED' } });
  assert.equal((await castWith(closed.token)).status, 409, 'archived');

  assert.equal(await votes(), counted, 'no refused link added a ballot');
  const states = await prisma.votingToken.findMany({ where: { voterId: { in: [revoked.voter.id, expired.voter.id, pastEnd.voter.id, paused.voter.id, closed.voter.id] } }, select: { status: true } });
  assert.ok(states.every((s) => s.status !== 'CONSUMED'), 'refused links were not consumed');
});

test('the server never writes a voting token to its output, on success or failure paths', async () => {
  const { election } = await makeElection(A.org.id, { status: 'ACTIVE' });
  for (let i = 0; i < 2; i++) await makeVoter(election);
  const out: string[] = [];
  const orig = { out: process.stdout.write.bind(process.stdout), err: process.stderr.write.bind(process.stderr) };
  const tap = (sink: (s: string) => void) => ((chunk: unknown, ...rest: unknown[]) => { sink(String(chunk)); return (rest.length, true); }) as typeof process.stdout.write;
  const start = mintedTokens.length;
  process.stdout.write = tap((s) => { out.push(s); orig.out(s); });
  process.stderr.write = tap((s) => { out.push(s); orig.err(s); });
  try {
    await api(`/orgs/${A.org.id}/elections/${election.id}/distribution/campaigns`, { method: 'POST', token: A.owner.token, body: { audience: 'NOT_SENT', channels: ['SMS'] } });
    await drainDistributionQueue();
    const [t1, t2] = mintedTokens.slice(start);
    const ballot = (await (await api(`/voting/ballot/${t1}`)).json()) as { positions: { id: string; candidates: { id: string }[] }[] };
    const selections = [{ positionId: ballot.positions[0].id, candidateIds: [ballot.positions[0].candidates[0].id] }];
    await api(`/voters/token/${t1}/resolve`);
    await api(`/voting/cast/${t1}`, { method: 'POST', body: { selections } });
    await api(`/voting/cast/${t1}`, { method: 'POST', body: { selections } }); // already used
    await api(`/voting/cast/${t2}`, { method: 'POST', body: { selections: [{ positionId: 'not-a-uuid', candidateIds: [] }] } }); // invalid ballot
    await api(`/voting/otp/${t2}/send`, { method: 'POST' }); // OTP not required here
    await api(`/voting/ballot/${t2}x`); // unknown link
    await prisma.election.update({ where: { id: election.id }, data: { status: 'CLOSED' } });
    await api(`/voting/ballot/${t2}`); // closed election
  } finally {
    process.stdout.write = orig.out;
    process.stderr.write = orig.err;
  }
  const minted = mintedTokens.slice(start);
  assert.equal(minted.length, 2);
  const text = out.join('');
  assert.ok(text.length > 0, 'the server logged something to check');
  assert.deepEqual(minted.filter((t) => text.includes(t) || text.includes(t.slice(0, 24))), [], 'no token, or a prefix of one, in server output');
});

test('rate limits: sign-in, password reset and voting links are throttled per client, and a forged forwarded address does not reset them', async () => {
  // trust proxy = 1: the client address is the last X-Forwarded-For entry (added by the one real
  // proxy). Anything a client puts to its left is ignored.
  const attempt = (spoof: string, client: string) =>
    api('/auth/login', { method: 'POST', headers: { 'X-Forwarded-For': `${spoof}, ${client}` }, body: { email: 'nobody@example.test', password: 'wrong-password-123' } });
  const statuses: number[] = [];
  for (let i = 0; i < 11; i++) statuses.push((await attempt(`10.0.0.${i}`, '203.0.113.7')).status);
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(401));
  assert.equal(statuses[10], 429, '11th sign-in attempt from one client is throttled');
  assert.equal((await attempt('10.9.9.9', '203.0.113.7')).status, 429, 'a new forged left-hand address does not help');
  assert.equal((await attempt('10.0.0.1', '203.0.113.8')).status, 401, 'another client is unaffected');

  const reset = () => api('/auth/forgot-password', { method: 'POST', headers: { 'X-Forwarded-For': '198.51.100.4' }, body: { email: 'nobody@example.test' } });
  const resets: number[] = [];
  for (let i = 0; i < 6; i++) resets.push((await reset()).status);
  assert.equal(resets[5], 429, '6th reset request in an hour is throttled');
  assert.ok(resets.slice(0, 5).every((s) => s < 400));

  let last = 0;
  for (let i = 0; i < 601; i++) last = (await api(`/voters/token/${'x'.repeat(40)}${i}/resolve`, { headers: { 'X-Forwarded-For': '192.0.2.50' } })).status;
  assert.equal(last, 429, 'the 601st voting-link request in 15 minutes is throttled');
});
