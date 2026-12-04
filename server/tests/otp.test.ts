/** Phase 8: optional phone verification. Synthetic data only; SMS is captured, never sent. */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import jwt from 'jsonwebtoken';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, uniq, E, type Api } from './helpers';
import { setProviderForTests, type MessagingProvider } from '../src/lib/messaging';
import { signBallotGrant, MAX_ATTEMPTS, MAX_SENDS_PER_DAY } from '../src/modules/voting/otp.service';
import * as voterService from '../src/modules/voters/voter.service';

let server: Server;
let base: string;
let api: Api;
const texts: { to: string; text: string }[] = [];

const capture: MessagingProvider = {
  name: 'capture',
  channel: 'SMS',
  async send() {
    return { providerMessageId: null, status: 'queued' };
  },
  async sendText(to, text) {
    texts.push({ to, text });
    return { providerMessageId: null, status: 'queued' };
  },
};

before(async () => {
  const s = await startServer();
  server = s.server;
  base = s.base;
  api = apiFor(s.base);
  setProviderForTests('SMS', capture);
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

beforeEach(() => {
  texts.length = 0;
});

const codeFrom = (i = texts.length - 1) => /^(\d{6}) /.exec(texts[i].text)![1];

/** An open election with OTP on, and one voter with a link. */
async function setup(opts: { phone?: string | null } = {}) {
  const org = await makeOrg({ name: 'Verified Club' });
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const { election, position, candidates } = await makeElection(org.id, { status: 'DRAFT' });
  const patch = await api(E(election), { method: 'PATCH', token: owner.token, body: { settings: { otpMode: 'SMS' } } });
  assert.equal(patch.status, 200);
  await api(`${E(election)}/open`, { method: 'POST', token: owner.token });
  const voter = await prisma.voter.create({ data: { electionId: election.id, organizationId: org.id, membershipNumber: uniq('O'), fullName: 'Otp Voter', phone: opts.phone === undefined ? '08032223333' : opts.phone } });
  const { votingLink, token } = await voterService.issueToken(election.id, voter.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });
  return { org, owner, election, position, candidates, voter, raw: votingLink.split('/vote/')[1], tokenId: token.id };
}

const send = (raw: string) => api(`/voting/otp/${raw}/send`, { method: 'POST' });
const verify = (raw: string, code: string) => api(`/voting/otp/${raw}/verify`, { method: 'POST', body: { code } });
const ballot = (raw: string, grant?: string) => api(`/voting/ballot/${raw}`, { headers: grant ? { 'X-Ballot-Access': grant } : {} });
const cast = (raw: string, body: unknown, grant?: string) => api(`/voting/cast/${raw}`, { method: 'POST', body, headers: grant ? { 'X-Ballot-Access': grant } : {} });

test('with OTP on, the link alone opens nothing; resolve says a code is needed and where it goes', async () => {
  const w = await setup();
  const resolved = (await (await api(`/voters/token/${w.raw}/resolve`)).json()) as { election: { otpRequired: boolean }; otpPhone: string };
  assert.equal(resolved.election.otpRequired, true);
  assert.match(resolved.otpPhone, /^\+234•+333$/);
  const res = await ballot(w.raw);
  assert.equal(res.status, 403);
  assert.equal(((await res.json()) as { code: string }).code, 'OTP_REQUIRED');
  const castRes = await cast(w.raw, { selections: [{ positionId: w.position.id, candidateIds: [w.candidates[0].id] }] });
  assert.equal(castRes.status, 403);
  assert.equal(await prisma.vote.count({ where: { electionId: w.election.id } }), 0);
});

test('a code goes to the REGISTERED phone; a correct code yields a grant that opens the ballot and allows the vote', async () => {
  const w = await setup();
  const sent = await send(w.raw);
  assert.equal(sent.status, 200);
  const body = (await sent.json()) as { sentTo: string; expiresInSeconds: number };
  assert.equal(texts.length, 1);
  assert.equal(texts[0].to, '+2348032223333', 'only the number on the voter roll');
  assert.ok(!JSON.stringify(body).includes(codeFrom()), 'the code is never in the response');
  assert.match(body.sentTo, /•/);

  const ok = await verify(w.raw, codeFrom());
  assert.equal(ok.status, 200);
  const { grant } = (await ok.json()) as { grant: string };
  // Verification alone changes nothing about the link or the voter's status.
  assert.equal((await prisma.votingToken.findUniqueOrThrow({ where: { id: w.tokenId } })).status, 'ISSUED');
  assert.equal((await prisma.voter.findUniqueOrThrow({ where: { id: w.voter.id } })).votingStatus, 'ISSUED');

  assert.equal((await ballot(w.raw, grant)).status, 200);
  const castRes = await cast(w.raw, { selections: [{ positionId: w.position.id, candidateIds: [w.candidates[0].id] }] }, grant);
  assert.equal(castRes.status, 201);
  // The grant cannot vote again: the link is used.
  assert.equal((await cast(w.raw, { selections: [{ positionId: w.position.id, candidateIds: [w.candidates[1].id] }] }, grant)).status, 410);
});

test('a grant only works with its own link, in its own election, until it expires; forged grants fail', async () => {
  const a = await setup();
  const b = await setup();
  await send(a.raw);
  const { grant } = (await (await verify(a.raw, codeFrom())).json()) as { grant: string };
  assert.equal((await ballot(b.raw, grant)).status, 403, 'A’s grant does not open B’s ballot');
  assert.equal((await ballot(a.raw, signBallotGrant(a.tokenId, a.election.id, -10))).status, 403, 'expired grant');
  assert.equal((await ballot(a.raw, signBallotGrant(a.tokenId, b.election.id))).status, 403, 'grant for another election');
  const forged = jwt.sign({ typ: 'ballot-access', eid: a.election.id }, process.env.JWT_SECRET!, { subject: a.tokenId, audience: 'ballot-access', expiresIn: 600 });
  assert.equal((await ballot(a.raw, forged)).status, 403, 'a grant signed with the session secret is not accepted');
  // ...and a ballot grant is useless as an admin session token.
  assert.equal((await api(`/orgs/${a.org.id}`, { token: grant })).status, 401);
});

test('wrong codes are limited; after the limit even the right code fails until a new one is sent', async () => {
  const w = await setup();
  await send(w.raw);
  const right = codeFrom();
  const wrong = right === '000000' ? '111111' : '000000';
  for (let i = 1; i < MAX_ATTEMPTS; i++) {
    const r = await verify(w.raw, wrong);
    assert.equal(r.status, 400);
    assert.match(((await r.json()) as { message: string }).message, new RegExp(`${MAX_ATTEMPTS - i} attempt`));
  }
  assert.equal((await verify(w.raw, wrong)).status, 429, 'the last wrong attempt locks it');
  assert.equal((await verify(w.raw, right)).status, 429, 'the correct code no longer works');
  await prisma.otpChallenge.update({ where: { tokenId: w.tokenId }, data: { lastSentAt: new Date(Date.now() - 60_000) } });
  await send(w.raw);
  assert.equal((await verify(w.raw, codeFrom())).status, 200, 'a fresh code works');
});

test('parallel guessing cannot exceed the attempt limit', async () => {
  const w = await setup();
  await send(w.raw);
  const right = codeFrom();
  const guesses = Array.from({ length: 20 }, (_, i) => String(i).padStart(6, '0')).filter((g) => g !== right);
  const statuses = await Promise.all(guesses.map((g) => verify(w.raw, g).then((r) => r.status)));
  assert.equal(statuses.filter((s) => s === 400).length, MAX_ATTEMPTS - 1);
  assert.ok(statuses.every((s) => s === 400 || s === 429));
  assert.equal((await prisma.otpChallenge.findUniqueOrThrow({ where: { tokenId: w.tokenId } })).attempts, MAX_ATTEMPTS);
});

test('codes expire, work once, and are never stored or audited in readable form', async () => {
  const w = await setup();
  await send(w.raw);
  const code = codeFrom();
  const challenge = await prisma.otpChallenge.findUniqueOrThrow({ where: { tokenId: w.tokenId } });
  assert.ok(challenge.codeHash && !challenge.codeHash.includes(code));
  const dump = JSON.stringify([challenge, await prisma.auditLog.findMany({ where: { electionId: w.election.id } })]);
  assert.ok(!dump.includes(code), 'the code appears nowhere');

  await prisma.otpChallenge.update({ where: { tokenId: w.tokenId }, data: { expiresAt: new Date(Date.now() - 1000) } });
  const expired = await verify(w.raw, code);
  assert.equal(expired.status, 400);
  assert.equal(((await expired.json()) as { code: string }).code, 'OTP_EXPIRED');

  await prisma.otpChallenge.update({ where: { tokenId: w.tokenId }, data: { lastSentAt: new Date(Date.now() - 60_000) } });
  await send(w.raw);
  const fresh = codeFrom();
  assert.equal((await verify(w.raw, fresh)).status, 200);
  assert.equal((await verify(w.raw, fresh)).status, 400, 'a code cannot be used twice');
  const actions = (await prisma.auditLog.findMany({ where: { electionId: w.election.id, action: { startsWith: 'OTP_' } } })).map((a) => a.action);
  assert.ok(actions.includes('OTP_SENT') && actions.includes('OTP_VERIFIED'));
});

test('resends have a cooldown and a daily budget per link', async () => {
  const w = await setup();
  assert.equal((await send(w.raw)).status, 200);
  const again = await send(w.raw);
  assert.equal(again.status, 429);
  assert.equal(((await again.json()) as { code: string }).code, 'OTP_COOLDOWN');
  for (let i = 1; i < MAX_SENDS_PER_DAY; i++) {
    await prisma.otpChallenge.update({ where: { tokenId: w.tokenId }, data: { lastSentAt: new Date(Date.now() - 60_000) } });
    assert.equal((await send(w.raw)).status, 200);
  }
  await prisma.otpChallenge.update({ where: { tokenId: w.tokenId }, data: { lastSentAt: new Date(Date.now() - 60_000) } });
  const capped = await send(w.raw);
  assert.equal(capped.status, 429);
  assert.equal(((await capped.json()) as { code: string }).code, 'OTP_SEND_LIMIT');
  assert.equal(texts.length, MAX_SENDS_PER_DAY);
});

test('a voter without a phone, a used or revoked link, or an election without OTP cannot get a code', async () => {
  const noPhone = await setup({ phone: null });
  const r = await send(noPhone.raw);
  assert.equal(r.status, 409);
  assert.equal(((await r.json()) as { code: string }).code, 'NO_PHONE');

  const w = await setup();
  await prisma.votingToken.update({ where: { id: w.tokenId }, data: { status: 'REVOKED' } });
  assert.equal((await send(w.raw)).status, 410);

  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const { election } = await makeElection(org.id, { status: 'ACTIVE' });
  const v = await prisma.voter.create({ data: { electionId: election.id, organizationId: org.id, membershipNumber: uniq('N'), fullName: 'No Otp', phone: '08030001111' } });
  const { votingLink } = await voterService.issueToken(election.id, v.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });
  const raw = votingLink.split('/vote/')[1];
  assert.equal((await send(raw)).status, 409);
  assert.equal((await ballot(raw)).status, 200, 'elections without OTP open with the link alone, as before');
  assert.equal(texts.length, 0);
});

test('OTP can only be switched on with SMS configured, and is frozen once voting starts', async () => {
  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const { election, position, candidates } = await makeElection(org.id, { status: 'DRAFT' });
  setProviderForTests('SMS', null);
  try {
    const off = await api(E(election), { method: 'PATCH', token: owner.token, body: { settings: { otpMode: 'SMS' } } });
    assert.equal(off.status, 409, 'no SMS provider, no OTP');
  } finally {
    setProviderForTests('SMS', capture);
  }
  await api(`${E(election)}/open`, { method: 'POST', token: owner.token });
  const v = await prisma.voter.create({ data: { electionId: election.id, organizationId: org.id, membershipNumber: uniq('F'), fullName: 'Freeze', phone: '08030002222' } });
  const { votingLink } = await voterService.issueToken(election.id, v.id, { id: owner.user.id, fullName: 'Owner', role: 'ORG_OWNER' });
  assert.equal((await cast(votingLink.split('/vote/')[1], { selections: [{ positionId: position.id, candidateIds: [candidates[0].id] }] })).status, 201);
  const frozen = await api(E(election), { method: 'PATCH', token: owner.token, body: { settings: { otpMode: 'SMS' } } });
  assert.equal(frozen.status, 409);
  assert.match(((await frozen.json()) as { message: string }).message, /phone verification can no longer/);
  void base;
});
