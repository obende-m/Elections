/**
 * Phase 9: secret-ballot elections. These tests attack the stored data the way someone with read access to
 * the live database would, and assert that no column, timestamp or transaction id ties a voter to a choice.
 * Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeVoter, E, type Api } from './helpers';
import * as voterService from '../src/modules/voters/voter.service';
import { BALLOT_BATCH_MIN } from '../src/lib/ballotBox';

let server: Server;
let api: Api;
let org: { id: string };
let owner: Awaited<ReturnType<typeof makeMember>>;
let committee: Awaited<ReturnType<typeof makeMember>>;

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  org = await makeOrg({ name: 'Secret Union' });
  owner = await makeMember(org.id, 'ORG_OWNER');
  committee = await makeMember(org.id, 'COMMITTEE_MEMBER');
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

type Ballot = { positions: { id: string; candidates: { id: string; name: string }[] }[] };

/** A secret election (the default for new elections) with one 1-seat position and a 2-seat position, opened. */
async function openSecretElection(title = 'Executive Election') {
  const created = await api(`/orgs/${org.id}/elections`, { method: 'POST', token: owner.token, body: { title, year: 2026 } });
  const election = ((await created.json()) as { election: { id: string; organizationId: string } }).election;
  const add = async (positionTitle: string, maxSelections: number, names: string[]) => {
    const p = ((await (await api(`${E(election)}/positions`, { method: 'POST', token: owner.token, body: { title: positionTitle, maxSelections } })).json()) as { position: { id: string } }).position;
    for (const name of names) await api(`${E(election)}/candidates`, { method: 'POST', token: owner.token, body: { positionId: p.id, name } });
  };
  await add('Chair', 1, ['Ada', 'Bayo']);
  await add('Council', 2, ['Chi', 'Dayo', 'Efe']);
  assert.equal((await api(`${E(election)}/open`, { method: 'POST', token: owner.token })).status, 200);
  return election;
}

async function linkFor(election: { id: string; organizationId: string }, name: string) {
  const voter = await makeVoter(election, name);
  const { votingLink } = await voterService.issueToken(election.id, voter.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });
  return { voter, token: votingLink.split('/vote/')[1] };
}

/** Casts a ballot through the public API: Chair = chairIdx, Council = councilIdx (empty = abstain). */
async function vote(token: string, chairIdx: number, councilIdx: number[]) {
  const ballot = (await (await api(`/voting/ballot/${token}`)).json()) as Ballot;
  const [chair, council] = ballot.positions;
  const res = await api(`/voting/cast/${token}`, {
    method: 'POST',
    body: { selections: [{ positionId: chair.id, candidateIds: [chair.candidates[chairIdx].id] }, { positionId: council.id, candidateIds: councilIdx.map((i) => council.candidates[i].id) }] },
  });
  assert.equal(res.status, 201);
  return ((await res.json()) as { referenceNumber: string }).referenceNumber;
}

const results = async (election: { id: string; organizationId: string }) =>
  (await (await api(`${E(election)}/results`, { token: owner.token })).json()) as {
    ballotSecrecy: string;
    pendingBallots: number;
    ballotsCast: number;
    positions: { title: string; abstentions: number; candidates: { name: string; voteCount: number }[] }[];
  };

test('new elections are secret by default; stored elections without the setting stay open', async () => {
  const created = await api(`/orgs/${org.id}/elections`, { method: 'POST', token: owner.token, body: { title: 'Default check', year: 2026 } });
  const { election } = (await created.json()) as { election: { id: string; organizationId: string } };
  const detail = (await (await api(E(election), { token: owner.token })).json()) as { election: { settings: { ballotSecrecy: string } } };
  assert.equal(detail.election.settings.ballotSecrecy, 'SECRET');
  const legacyLike = await prisma.election.create({ data: { organizationId: org.id, title: 'Old', year: 2025 } });
  const legacyDetail = (await (await api(E(legacyLike), { token: owner.token })).json()) as { election: { settings: { ballotSecrecy: string } } };
  assert.equal(legacyDetail.election.settings.ballotSecrecy, 'OPEN');
});

test('ballots wait in the sealed box until a batch of at least five, then are counted correctly', async () => {
  const election = await openSecretElection('Batching');
  const voters = [];
  for (let i = 0; i < BALLOT_BATCH_MIN + 2; i++) voters.push(await linkFor(election, `Batch Voter ${i}`));

  // Four ballots: participation counted, choices still sealed.
  for (let i = 0; i < BALLOT_BATCH_MIN - 1; i++) await vote(voters[i].token, i % 2, [0]);
  let r = await results(election);
  assert.equal(r.ballotSecrecy, 'SECRET');
  assert.equal(r.ballotsCast, BALLOT_BATCH_MIN - 1, 'turnout counts every ballot cast');
  assert.equal(r.pendingBallots, BALLOT_BATCH_MIN - 1);
  assert.equal(r.positions[0].candidates.reduce((a, c) => a + c.voteCount, 0), 0, 'no choice is visible before a batch');
  assert.equal(await prisma.vote.count({ where: { electionId: election.id } }), 0);

  // Fifth ballot: the batch is counted.
  await vote(voters[BALLOT_BATCH_MIN - 1].token, 0, [1, 2]);
  r = await results(election);
  assert.equal(r.pendingBallots, 0);
  assert.equal(r.ballotsCast, BALLOT_BATCH_MIN);
  const chair = Object.fromEntries(r.positions[0].candidates.map((c) => [c.name, c.voteCount]));
  assert.deepEqual(chair, { Ada: 3, Bayo: 2 });
  const council = Object.fromEntries(r.positions[1].candidates.map((c) => [c.name, c.voteCount]));
  assert.deepEqual(council, { Chi: 4, Dayo: 1, Efe: 1 });

  // Two more (below the batch size) are counted only when the election closes.
  await vote(voters[BALLOT_BATCH_MIN].token, 1, []);
  await vote(voters[BALLOT_BATCH_MIN + 1].token, 1, [2]);
  assert.equal((await results(election)).pendingBallots, 2);
  assert.equal((await api(`${E(election)}/close`, { method: 'POST', token: owner.token })).status, 200);
  assert.equal(await prisma.pendingBallot.count({ where: { electionId: election.id } }), 0, 'closing empties the box');
  r = await results(election);
  assert.equal(r.ballotsCast, BALLOT_BATCH_MIN + 2);
  assert.deepEqual(Object.fromEntries(r.positions[0].candidates.map((c) => [c.name, c.voteCount])), { Ada: 3, Bayo: 4 });
  assert.deepEqual(Object.fromEntries(r.positions[1].candidates.map((c) => [c.name, c.voteCount])), { Chi: 4, Dayo: 1, Efe: 2 });
  assert.equal(r.positions[1].abstentions, 1, 'an abstention is counted at batch time too');
  const snapshot = (await prisma.electionResultSnapshot.findUniqueOrThrow({ where: { electionId: election.id } })).data as { ballotsCast: number; pendingBallots: number };
  assert.equal(snapshot.ballotsCast, BALLOT_BATCH_MIN + 2);
  assert.equal(snapshot.pendingBallots, 0, 'the certified result contains every ballot');
});

test('nothing stored links a voter to a choice: no voterId, no shared transaction id, no matching timestamps', async () => {
  const election = await openSecretElection('Unlinkability');
  const voters = [];
  for (let i = 0; i < BALLOT_BATCH_MIN; i++) voters.push(await linkFor(election, `Link Voter ${i}`));
  for (let i = 0; i < BALLOT_BATCH_MIN; i++) await vote(voters[i].token, i % 2, [i % 3]);

  const votes = await prisma.vote.findMany({ where: { electionId: election.id } });
  assert.ok(votes.length >= BALLOT_BATCH_MIN);
  assert.ok(votes.every((v) => v.voterId === null), 'no vote names its voter');

  // Transaction ids: what the voter's transaction wrote vs what the counting transaction wrote.
  const tokenXids = await prisma.$queryRaw<{ x: string }[]>`SELECT xmin::text AS x FROM voting_tokens WHERE "electionId" = ${election.id} AND status = 'CONSUMED'`;
  const voteXids = await prisma.$queryRaw<{ x: string }[]>`SELECT DISTINCT xmin::text AS x FROM votes WHERE "electionId" = ${election.id}`;
  assert.equal(voteXids.length, 1, 'the whole batch was written by one transaction');
  assert.ok(!tokenXids.some((t) => t.x === voteXids[0].x), 'no vote shares a transaction id with any consumed token');

  // Timestamps: every vote carries the batch time; none equals the moment a token was used.
  const consumedAt = (await prisma.votingToken.findMany({ where: { electionId: election.id, status: 'CONSUMED' }, select: { consumedAt: true } })).map((t) => t.consumedAt!.getTime());
  assert.equal(new Set(votes.map((v) => v.castAt.getTime())).size, 1, 'one shared batch time');
  assert.ok(!consumedAt.includes(votes[0].castAt.getTime()));
  const tallyTimes = (await prisma.candidateTally.findMany({ where: { electionId: election.id } })).map((t) => t.updatedAt.getTime());
  assert.ok(tallyTimes.every((t) => !consumedAt.includes(t)), 'no candidate tally was touched at a voter’s moment');
});

test('the ballot box holds nothing readable, and the audit trail records only that someone voted', async () => {
  const election = await openSecretElection('Sealed box');
  const { token } = await linkFor(election, 'Sealed Voter');
  const ref = await vote(token, 0, [0, 1]);
  const pending = await prisma.pendingBallot.findMany({ where: { electionId: election.id } });
  assert.equal(pending.length, 1);
  const raw = JSON.stringify(pending);
  const ballot = (await prisma.position.findMany({ where: { electionId: election.id }, include: { candidates: true } })).flatMap((p) => [p.id, ...p.candidates.map((c) => c.id)]);
  for (const secret of [ref, ...ballot]) assert.ok(!raw.includes(secret), 'pending ballot exposes a receipt or a choice');
  const audit = await prisma.auditLog.findFirstOrThrow({ where: { electionId: election.id, action: 'VOTE_CAST' } });
  assert.ok(!JSON.stringify(audit.metadata).includes(ref), 'no receipt in the audit trail');
  assert.equal((audit.metadata as { positionsVoted?: number }).positionsVoted, undefined, 'not even how many positions were chosen');
});

test('vote records do not exist for a secret election; receipts confirm a ballot but never its voter', async () => {
  const election = await openSecretElection('Receipts');
  const refs: string[] = [];
  for (let i = 0; i < BALLOT_BATCH_MIN; i++) refs.push(await vote((await linkFor(election, `Receipt Voter ${i}`)).token, 0, []));
  assert.equal((await api(`${E(election)}/voting/records`, { token: committee.token })).status, 409);
  const check = (await (await api(`${E(election)}/voting/receipts/${refs[2]}`, { token: committee.token })).json()) as Record<string, unknown>;
  assert.equal(check.found, true);
  assert.equal(check.secret, true);
  assert.equal(check.contestsVoted, 1);
  assert.equal(check.contestsAbstained, 1);
  for (const key of ['voter', 'linkHistory', 'castAt']) assert.equal(check[key], undefined, `receipt check reveals ${key}`);
});

test('the database itself refuses a vote that names its voter in a secret election', async () => {
  const election = await openSecretElection('Trigger');
  const { voter } = await linkFor(election, 'Trigger Voter');
  const position = await prisma.position.findFirstOrThrow({ where: { electionId: election.id }, include: { candidates: true } });
  await assert.rejects(
    prisma.vote.create({ data: { electionId: election.id, organizationId: org.id, positionId: position.id, candidateId: position.candidates[0].id, voterId: voter.id, referenceNumber: 'X-SECRET' } }),
    /secret-ballot election/
  );
});

test('the ballot mode can be chosen before voting starts, and is frozen after the first ballot', async () => {
  const created = await api(`/orgs/${org.id}/elections`, { method: 'POST', token: owner.token, body: { title: 'Mode', year: 2026 } });
  const { election } = (await created.json()) as { election: { id: string; organizationId: string } };
  const setMode = (ballotSecrecy: string) => api(E(election), { method: 'PATCH', token: owner.token, body: { settings: { ballotSecrecy } } });
  assert.equal((await setMode('OPEN')).status, 200);
  assert.equal((await setMode('SECRET')).status, 200);
  assert.equal((await setMode('MAYBE')).status, 400);
  const p = ((await (await api(`${E(election)}/positions`, { method: 'POST', token: owner.token, body: { title: 'Chair', maxSelections: 1 } })).json()) as { position: { id: string } }).position;
  await api(`${E(election)}/candidates`, { method: 'POST', token: owner.token, body: { positionId: p.id, name: 'Solo' } });
  await api(`${E(election)}/open`, { method: 'POST', token: owner.token });
  const { token } = await linkFor(election, 'Mode Voter');
  const ballot = (await (await api(`/voting/ballot/${token}`)).json()) as Ballot;
  await api(`/voting/cast/${token}`, { method: 'POST', body: { selections: [{ positionId: ballot.positions[0].id, candidateIds: [ballot.positions[0].candidates[0].id] }] } });
  const frozen = await setMode('OPEN');
  assert.equal(frozen.status, 409);
  assert.match(((await frozen.json()) as { message: string }).message, /secret or open ballot can no longer change/);
});

test('a secret ballot still cannot be cast twice, and a failed cast leaves nothing in the box', async () => {
  const election = await openSecretElection('Double');
  const { token } = await linkFor(election, 'Double Voter');
  await vote(token, 0, []);
  // A fully valid ballot, so the only reason to refuse is that this link has already voted.
  const positions = await prisma.position.findMany({ where: { electionId: election.id }, orderBy: { displayOrder: 'asc' }, include: { candidates: true } });
  const selections = positions.map((p) => ({ positionId: p.id, candidateIds: [p.candidates[0].id] }));
  const again = await api(`/voting/cast/${token}`, { method: 'POST', body: { selections } });
  assert.equal(again.status, 410);
  assert.equal(await prisma.pendingBallot.count({ where: { electionId: election.id } }), 1, 'exactly one ballot in the box');
});

test('open-ballot elections keep naming the voter on the committee-only record (unchanged behaviour)', async () => {
  const election = await openSecretElection('Open mode');
  await prisma.election.update({ where: { id: election.id }, data: { settings: { ballotSecrecy: 'OPEN', receiptPrefix: 'OPN', voterIdLabel: 'Membership number', voterGroupLabel: null, voterInstructions: null } } });
  const { voter, token } = await linkFor(election, 'Open Voter');
  await vote(token, 0, [0]);
  assert.equal(await prisma.pendingBallot.count({ where: { electionId: election.id } }), 0);
  const rows = await prisma.vote.findMany({ where: { electionId: election.id } });
  assert.ok(rows.length === 2 && rows.every((v) => v.voterId === voter.id));
  assert.equal((await api(`${E(election)}/voting/records`, { token: committee.token })).status, 200);
});

test('under a concurrent burst with the election closing mid-way, every accepted secret ballot is counted exactly once', async () => {
  const election = await openSecretElection('Burst');
  const voters = [];
  for (let i = 0; i < 30; i++) voters.push(await linkFor(election, `Burst Voter ${i}`));
  const positions = await prisma.position.findMany({ where: { electionId: election.id }, orderBy: { displayOrder: 'asc' }, include: { candidates: { orderBy: { displayOrder: 'asc' } } } });
  const [chair, council] = positions;
  const casts = voters.map((v, i) =>
    api(`/voting/cast/${v.token}`, {
      method: 'POST',
      body: { selections: [{ positionId: chair.id, candidateIds: [chair.candidates[i % 2].id] }, { positionId: council.id, candidateIds: [council.candidates[i % 3].id] }] },
    }).then((r) => r.status)
  );
  const closing = (async () => {
    // Close once a dozen ballots are in: some counted batches, some still waiting, others still arriving.
    const cast = async () => (await prisma.electionTally.findUnique({ where: { electionId: election.id } }))?.ballotsCast ?? 0;
    for (let i = 0; i < 400 && (await cast()) < 12; i++) await new Promise((r) => setTimeout(r, 5));
    return (await api(`${E(election)}/close`, { method: 'POST', token: owner.token })).status;
  })();
  const statuses = await Promise.all(casts);
  assert.equal(await closing, 200);
  const accepted = statuses.filter((s) => s === 201).length;
  assert.ok(statuses.every((s) => s === 201 || s === 409 || s === 423), `unexpected statuses ${[...new Set(statuses)]}`);

  assert.equal(await prisma.pendingBallot.count({ where: { electionId: election.id } }), 0, 'nothing left in the box');
  const snapshot = (await prisma.electionResultSnapshot.findUniqueOrThrow({ where: { electionId: election.id } })).data as { ballotsCast: number; positions: { candidates: { voteCount: number }[] }[] };
  assert.equal(snapshot.ballotsCast, accepted, 'certified ballots = accepted ballots');
  const chairTotal = snapshot.positions[0].candidates.reduce((a, c) => a + c.voteCount, 0);
  const councilTotal = snapshot.positions[1].candidates.reduce((a, c) => a + c.voteCount, 0);
  assert.equal(chairTotal, accepted, 'each accepted ballot counted once for Chair');
  assert.equal(councilTotal, accepted, 'and once for Council');
  assert.equal(await prisma.vote.count({ where: { electionId: election.id } }), accepted * 2);
  assert.equal(await prisma.vote.count({ where: { electionId: election.id, voterId: { not: null } } }), 0);
});

test('a vote and its audit record succeed or fail together: a voter is never told a recorded vote failed', async () => {
  const election = await openSecretElection('Atomic audit');
  const { voter, token } = await linkFor(election, 'Atomic Voter');
  const ballot = (await (await api(`/voting/ballot/${token}`)).json()) as Ballot;
  const selections = ballot.positions.map((p) => ({ positionId: p.id, candidateIds: [p.candidates[0].id] }));
  const cast = () => api(`/voting/cast/${token}`, { method: 'POST', body: { selections } });

  // Make only this election's VOTE_CAST audit row fail, as it could under overload.
  await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION test_fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'VOTE_CAST' AND NEW."electionId" = '${election.id}' THEN RAISE EXCEPTION 'test: audit unavailable'; END IF; RETURN NEW; END $$`);
  await prisma.$executeRawUnsafe('CREATE TRIGGER test_fail_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION test_fail_audit()');
  try {
    assert.equal((await cast()).status, 500);
  } finally {
    await prisma.$executeRawUnsafe('DROP TRIGGER test_fail_audit ON audit_logs');
    await prisma.$executeRawUnsafe('DROP FUNCTION test_fail_audit()');
  }
  assert.equal((await prisma.voter.findUniqueOrThrow({ where: { id: voter.id } })).votingStatus, 'ISSUED', 'nothing was recorded');
  assert.equal(await prisma.pendingBallot.count({ where: { electionId: election.id } }), 0);

  assert.equal((await cast()).status, 201, 'the same link still works');
  assert.equal(await prisma.auditLog.count({ where: { electionId: election.id, action: 'VOTE_CAST' } }), 1);
});
