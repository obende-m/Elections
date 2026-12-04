/** Phase 6: configurable elections (settings, receipts, voter-facing organisation details, duplication). Synthetic data only. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, makeVoter, E, uniq, type Api } from './helpers';
import * as voterService from '../src/modules/voters/voter.service';

let server: Server;
let api: Api;
let org: { id: string; name: string };
let owner: Awaited<ReturnType<typeof makeMember>>;
let auditor: Awaited<ReturnType<typeof makeMember>>;

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  org = await makeOrg({ name: 'Hillside Secondary School' });
  await prisma.organization.update({ where: { id: org.id }, data: { timezone: 'America/New_York' } });
  owner = await makeMember(org.id, 'ORG_OWNER');
  auditor = await makeMember(org.id, 'AUDITOR');
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

async function createElection(title = 'Prefect Elections') {
  const res = await api(`/orgs/${org.id}/elections`, { method: 'POST', token: owner.token, body: { title, year: 2026 } });
  assert.equal(res.status, 201);
  return ((await res.json()) as { election: { id: string; organizationId: string } }).election;
}

async function addBallot(election: { id: string; organizationId: string }) {
  const pos = await api(`${E(election)}/positions`, { method: 'POST', token: owner.token, body: { title: 'Head Prefect', maxSelections: 1 } });
  const position = ((await pos.json()) as { position: { id: string } }).position;
  for (const name of ['Amaka', 'Bola']) await api(`${E(election)}/candidates`, { method: 'POST', token: owner.token, body: { positionId: position.id, name } });
  return position;
}

type Detail = { election: { settings: { ballotSecrecy: string; receiptPrefix: string; voterIdLabel: string; voterGroupLabel: string | null; voterInstructions: string | null } } };

test('a new election gets typed default settings, with a receipt prefix from the organisation name', async () => {
  const election = await createElection();
  const detail = (await (await api(E(election), { token: auditor.token })).json()) as Detail;
  assert.deepEqual(detail.election.settings, { ballotSecrecy: 'SECRET', otpMode: 'OFF', receiptPrefix: 'HSS', voterInstructions: null, voterIdLabel: 'Membership number', voterGroupLabel: null });
});

test('settings are validated, merged, and the receipt prefix freezes once a ballot is cast', async () => {
  const election = await createElection('Settings check');
  const position = await addBallot(election);
  const patch = (settings: unknown, token = owner.token) => api(E(election), { method: 'PATCH', token, body: { settings } });

  assert.equal((await patch({ receiptPrefix: 'h1' })).status, 400, 'letters only');
  assert.equal((await patch({ unknownKey: true })).status, 400, 'no arbitrary keys');
  assert.equal((await patch({ voterIdLabel: 'Student ID' }, auditor.token)).status, 403, 'auditors cannot edit');
  // Open ballot here so the single test ballot is counted at once (secret ballots are counted in batches).
  const ok = await patch({ ballotSecrecy: 'OPEN', receiptPrefix: 'hillside', voterIdLabel: 'Student ID', voterGroupLabel: 'Class', voterInstructions: 'Vote for one prefect per position.' });
  assert.equal(ok.status, 200);
  const detail = (await (await api(E(election), { token: owner.token })).json()) as Detail;
  assert.deepEqual(detail.election.settings, { ballotSecrecy: 'OPEN', otpMode: 'OFF', receiptPrefix: 'HILLSIDE', voterIdLabel: 'Student ID', voterGroupLabel: 'Class', voterInstructions: 'Vote for one prefect per position.' });
  assert.equal((await patch({ voterGroupLabel: '' })).status, 200);
  assert.equal(((await (await api(E(election), { token: owner.token })).json()) as Detail).election.settings.voterGroupLabel, null, 'empty hides the field');

  // Open, cast one ballot, then the prefix may no longer change (other settings still may).
  assert.equal((await api(`${E(election)}/open`, { method: 'POST', token: owner.token })).status, 200);
  const voter = await makeVoter(election);
  const { votingLink } = await voterService.issueToken(election.id, voter.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });
  const token = votingLink.split('/vote/')[1];
  const ballot = (await (await api(`/voting/ballot/${token}`)).json()) as { positions: { id: string; candidates: { id: string }[] }[] };
  const cast = await api(`/voting/cast/${token}`, { method: 'POST', body: { selections: [{ positionId: position.id, candidateIds: [ballot.positions[0].candidates[0].id] }] } });
  const { referenceNumber } = (await cast.json()) as { referenceNumber: string };
  assert.match(referenceNumber, /^HILLSIDE-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/, 'the receipt carries the election’s prefix');
  const receipt = (await (await api(`${E(election)}/voting/receipts/${referenceNumber.toLowerCase().replace(/-/g, ' ')}`, { token: owner.token })).json()) as { found: boolean };
  assert.equal(receipt.found, true, 'and is found however it is typed');

  assert.equal((await patch({ receiptPrefix: 'NEWPREFIX' })).status, 409, 'prefix frozen after the first ballot');
  assert.equal((await patch({ voterInstructions: 'Updated guidance' })).status, 200, 'instructions can still be corrected');
});

test('voter screens get the organisation’s name and the election’s instructions, and the organisation’s time zone', async () => {
  const election = await createElection('Voter view');
  await addBallot(election);
  await api(E(election), { method: 'PATCH', token: owner.token, body: { startTime: '2030-01-15T13:00:00Z', settings: { voterInstructions: 'Bring your student card.' } } });
  const voter = await makeVoter(election);
  const { votingLink } = await voterService.issueToken(election.id, voter.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });
  const token = votingLink.split('/vote/')[1];

  const resolved = (await (await api(`/voters/token/${token}/resolve`)).json()) as { organization: { name: string; timeZone: string }; election: { instructions: string; voterIdLabel: string } };
  assert.equal(resolved.organization.name, 'Hillside Secondary School');
  assert.equal(resolved.organization.timeZone, 'America/New_York');
  assert.equal(resolved.election.instructions, 'Bring your student card.');
  assert.equal(resolved.election.voterIdLabel, 'Membership number');

  const notOpen = await api(`/voting/ballot/${token}`);
  assert.equal(notOpen.status, 409);
  const message = ((await notOpen.json()) as { message: string }).message;
  assert.match(message, /08:00/, '13:00 UTC is 08:00 in New York');
  assert.match(message, /Eastern Standard Time/);
  assert.doesNotMatch(message, /Nigeria/);
});

test('duplicating copies the ballot and settings (and optionally the roll) but never links, votes or tallies', async () => {
  const source = await createElection('2026 General');
  await addBallot(source);
  await api(E(source), { method: 'PATCH', token: owner.token, body: { settings: { voterGroupLabel: 'House', receiptPrefix: 'GEN' } } });
  const v1 = await makeVoter(source, 'Roll One');
  await makeVoter(source, 'Roll Two');
  await voterService.issueToken(source.id, v1.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });

  assert.equal((await api(`${E(source)}/duplicate`, { method: 'POST', token: auditor.token, body: { title: 'x' } })).status, 403);
  const res = await api(`${E(source)}/duplicate`, { method: 'POST', token: owner.token, body: { title: '2027 General', year: 2027, includeVoters: true } });
  assert.equal(res.status, 201);
  const copy = ((await res.json()) as { election: { id: string; organizationId: string; status: string; year: number } }).election;
  assert.equal(copy.status, 'DRAFT');
  assert.equal(copy.year, 2027);
  assert.equal(copy.organizationId, org.id);

  const [positions, candidates, voters, tokens, votes, tally] = await Promise.all([
    prisma.position.count({ where: { electionId: copy.id } }),
    prisma.candidate.findMany({ where: { electionId: copy.id }, include: { tally: true } }),
    prisma.voter.findMany({ where: { electionId: copy.id } }),
    prisma.votingToken.count({ where: { electionId: copy.id } }),
    prisma.vote.count({ where: { electionId: copy.id } }),
    prisma.electionTally.findUnique({ where: { electionId: copy.id } }),
  ]);
  assert.equal(positions, 1);
  assert.deepEqual(candidates.map((c) => c.name).sort(), ['Amaka', 'Bola']);
  assert.ok(candidates.every((c) => c.tally && c.tally.voteCount === 0), 'fresh tally rows');
  assert.deepEqual(voters.map((v) => v.fullName).sort(), ['Roll One', 'Roll Two']);
  assert.ok(voters.every((v) => v.votingStatus === 'NOT_ISSUED'), 'copied voters have no link');
  assert.equal(tokens, 0);
  assert.equal(votes, 0);
  assert.equal(tally, null);
  const detail = (await (await api(E(copy), { token: owner.token })).json()) as Detail;
  assert.equal(detail.election.settings.voterGroupLabel, 'House');
  assert.equal(detail.election.settings.receiptPrefix, 'GEN');
  assert.equal(await prisma.votingToken.count({ where: { voterId: v1.id, status: 'ISSUED' } }), 1, 'the source is untouched');
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'ELECTION_DUPLICATED', electionId: copy.id, organizationId: org.id } }));

  const noRoll = await api(`${E(source)}/duplicate`, { method: 'POST', token: owner.token, body: { title: 'Ballot only' } });
  const copy2 = ((await noRoll.json()) as { election: { id: string } }).election;
  assert.equal(await prisma.voter.count({ where: { electionId: copy2.id } }), 0);
});

test('an election from another organisation cannot be duplicated (404), not even into your own organisation', async () => {
  const other = await makeOrg();
  const { election: foreign } = await makeElection(other.id);
  assert.equal((await api(`${E(foreign)}/duplicate`, { method: 'POST', token: owner.token, body: { title: 'Stolen' } })).status, 404);
  assert.equal((await api(`/orgs/${org.id}/elections/${foreign.id}/duplicate`, { method: 'POST', token: owner.token, body: { title: 'Stolen' } })).status, 404);
  assert.equal(await prisma.election.count({ where: { title: 'Stolen' } }), 0);
});

test('report PDFs are produced for the organisation (no IDA identity)', async () => {
  const election = await createElection(uniq('Report'));
  await addBallot(election);
  for (const type of ['summary', 'positions', 'participation']) {
    const res = await api(`${E(election)}/reports/${type}/pdf`, { token: owner.token });
    assert.equal(res.status, 200, type);
    const raw = Buffer.from(await res.arrayBuffer()).toString('latin1');
    assert.ok(!/Igarra|IGARRA/.test(raw), `${type}.pdf still mentions Igarra`);
  }
});

test('voters can be imported using the election’s own column names', async () => {
  const election = await createElection('Import labels');
  await api(E(election), { method: 'PATCH', token: owner.token, body: { settings: { voterIdLabel: 'Student ID', voterGroupLabel: 'Class' } } });
  const csv = ['Student ID,Full Name,Class,Phone Number', 'STU-001,Ada Pupil,JSS 2,08011111111', 'STU-002,Bayo Pupil,SS 1,', ',No Id,SS 2,'].join('\n');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'pupils.csv');
  const port = (server.address() as import('node:net').AddressInfo).port;
  const res = await fetch(`http://127.0.0.1:${port}/api${E(election)}/voters/import`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${owner.token}` },
    body: form,
  });
  assert.equal(res.status, 200);
  const { report } = (await res.json()) as { report: { imported: unknown[]; invalid: { reason: string }[] } };
  assert.equal(report.imported.length, 2);
  assert.equal(report.invalid.length, 1);
  assert.match(report.invalid[0].reason, /Missing student id/);
  const ada = await prisma.voter.findFirstOrThrow({ where: { electionId: election.id, membershipNumber: 'STU-001' } });
  assert.equal(ada.ward, 'JSS 2', 'the "Class" column fills the grouping field');
  assert.equal(ada.organizationId, org.id);
});
