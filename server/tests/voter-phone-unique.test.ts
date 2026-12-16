/**
 * Two voters on one election's roll never share a phone number (D-034), however the number is written.
 * Checked on add, edit, import and the database itself; other elections are unaffected. Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, E, uniq, type Api } from './helpers';
import { dialableNumber, parsePhone, voterPhoneKey } from '../src/lib/phoneKey';

let server: Server;
let api: Api;
let base: string;
let org: { id: string };
let owner: Awaited<ReturnType<typeof makeMember>>;

before(async () => {
  const s = await startServer();
  server = s.server;
  base = s.base;
  api = apiFor(s.base);
  org = await makeOrg();
  owner = await makeMember(org.id, 'ORG_OWNER');
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

const addVoter = (election: { id: string; organizationId: string }, phone: string | undefined, membershipNumber = uniq('M')) =>
  api(`${E(election)}/voters`, { method: 'POST', token: owner.token, body: { membershipNumber, fullName: 'Phone Person', ...(phone !== undefined ? { phone } : {}) } });

test('the phone key treats local, international and spaced forms as one number', () => {
  const key = voterPhoneKey('08031234567');
  assert.equal(key, '+2348031234567');
  for (const same of ['+234 803 123 4567', '2348031234567', '8031234567', '00234-803-123-4567']) assert.equal(voterPhoneKey(same), key, same);
  assert.equal(voterPhoneKey(''), null);
  assert.equal(voterPhoneKey(null), null);
  assert.equal(voterPhoneKey('12-34'), '1234', 'not a real number: compared by digits');
});

test('adding a voter with a phone already on the roll is refused, in any format', async () => {
  const { election } = await makeElection(org.id);
  assert.equal((await addVoter(election, '08031110001')).status, 201);
  const dup = await addVoter(election, '+234 803 111 0001');
  assert.equal(dup.status, 409);
  const body = (await dup.json()) as { message: string; code: string };
  assert.equal(body.code, 'PHONE_IN_USE');
  assert.match(body.message, /already used by Phone Person/);
  // Voters without a phone are fine, as is the same number in another election.
  assert.equal((await addVoter(election, undefined)).status, 201);
  assert.equal((await addVoter(election, undefined)).status, 201);
  const { election: other } = await makeElection(org.id);
  assert.equal((await addVoter(other, '08031110001')).status, 201);
});

test('editing a voter onto another voter’s phone is refused; keeping their own is fine', async () => {
  const { election } = await makeElection(org.id);
  const a = (await (await addVoter(election, '08031110002')).json()) as { voter: { id: string } };
  const b = (await (await addVoter(election, '08031110003')).json()) as { voter: { id: string } };
  const patch = (id: string, body: unknown) => api(`${E(election)}/voters/${id}`, { method: 'PATCH', token: owner.token, body });
  assert.equal((await patch(b.voter.id, { phone: '2348031110002' })).status, 409);
  assert.equal((await patch(a.voter.id, { phone: '+2348031110002' })).status, 200, 'the same number rewritten');
  assert.equal((await patch(b.voter.id, { phone: '' })).status, 200, 'clearing a phone');
  assert.equal((await patch(a.voter.id, { phone: '08031110003' })).status, 200, 'a number freed by another voter');
});

test('import refuses rows that repeat a phone in the file or on the roll', async () => {
  const { election } = await makeElection(org.id);
  assert.equal((await addVoter(election, '08031110004', 'EXIST-1')).status, 201);
  const csv = [
    'Membership Number,Full Name,Phone Number',
    'IMP-1,First Row,08031110005',
    'IMP-2,Same In File,+234 803 111 0005',
    'IMP-3,Same As Roll,2348031110004',
    'EXIST-1,Existing Updated,08031110004',
    'IMP-4,No Phone,',
    'IMP-5,No Phone Either,',
  ].join('\n');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'roll.csv');
  const res = await fetch(`${base}/api${E(election)}/voters/import`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}` }, body: form });
  assert.equal(res.status, 200);
  const { report } = (await res.json()) as { report: { imported: { membershipNumber: string }[]; updated: unknown[]; invalid: { row: number; reason: string }[] } };
  assert.deepEqual(report.imported.map((r) => r.membershipNumber).sort(), ['IMP-1', 'IMP-4', 'IMP-5']);
  assert.equal(report.updated.length, 1, 'a voter keeping their own number is updated');
  assert.deepEqual(report.invalid.map((r) => r.row), [3, 4]);
  assert.match(report.invalid[0]!.reason, /also given for IMP-1 \(row 2\)/);
  assert.match(report.invalid[1]!.reason, /already used by EXIST-1/);
});

test('the database itself refuses a second voter with the same phone key', async () => {
  const { election } = await makeElection(org.id);
  const data = { electionId: election.id, organizationId: election.organizationId, fullName: 'Direct', phone: '08031110006', phoneKey: voterPhoneKey('08031110006') };
  await prisma.voter.create({ data: { ...data, membershipNumber: uniq('D') } });
  await assert.rejects(prisma.voter.create({ data: { ...data, membershipNumber: uniq('D') } }), /Unique constraint/);
});

test('copying an election keeps each voter’s phone and its key', async () => {
  const { election } = await makeElection(org.id);
  await addVoter(election, '08031110007');
  await addVoter(election, '08031110008');
  const res = await api(`${E(election)}/duplicate`, { method: 'POST', token: owner.token, body: { title: 'Copied roll', includeVoters: true } });
  assert.equal(res.status, 201);
  const { election: copy } = (await res.json()) as { election: { id: string } };
  const keys = (await prisma.voter.findMany({ where: { electionId: copy.id }, select: { phoneKey: true } })).map((v) => v.phoneKey).sort();
  assert.deepEqual(keys, ['+2348031110007', '+2348031110008']);
});

// Members can live anywhere (D-035).
test('numbers from any country are accepted with their country code and stored in international form', async () => {
  const { election } = await makeElection(org.id);
  for (const [typed, stored] of [
    ['+44 7911 123456', '+447911123456'],
    ['0044 7911 123457', '+447911123457'],
    ['+1 202 555 0123', '+12025550123'],
    ['447911123458', '+447911123458'],
    ['0803 222 0001', '+2348032220001'],
  ]) {
    const res = await addVoter(election, typed);
    assert.equal(res.status, 201, typed);
    const { voter } = (await res.json()) as { voter: { phone: string } };
    assert.equal(voter.phone, stored, typed);
  }
});

test('a number that cannot exist is refused with advice, not sent to the wrong person', async () => {
  const { election } = await makeElection(org.id);
  // A UK mobile typed the local way is not a Nigerian number.
  const res = await addVoter(election, '07911 123456');
  assert.equal(res.status, 400);
  const body = (await res.json()) as { message: string; code: string };
  assert.equal(body.code, 'PHONE_INVALID');
  assert.match(body.message, /not a valid phone number for \+234.*country code, e\.g\. \+44/);
  assert.equal((await addVoter(election, '12345')).status, 400);
});

test('numbers without a country code use the organisation’s default calling code', async () => {
  const ukOrg = await makeOrg();
  await prisma.organization.update({ where: { id: ukOrg.id }, data: { defaultCountryCode: '44' } });
  const ukOwner = await makeMember(ukOrg.id, 'ORG_OWNER');
  const { election } = await makeElection(ukOrg.id);
  const add = (phone: string) => api(`${E(election)}/voters`, { method: 'POST', token: ukOwner.token, body: { membershipNumber: uniq('UK'), fullName: 'Abroad', phone } });
  const res = await add('07911 123456');
  assert.equal(res.status, 201);
  assert.equal(((await res.json()) as { voter: { phone: string } }).voter.phone, '+447911123456');
  assert.equal((await add('+234 803 123 4567')).status, 201, 'members elsewhere still use their country code');
});

test('import stores international numbers and reports numbers that cannot exist', async () => {
  const { election } = await makeElection(org.id);
  const csv = ['Membership Number,Full Name,Phone Number', 'INT-1,Abroad,+44 7911 223344', 'INT-2,Local,0803 333 0001', 'INT-3,Typed Locally Abroad,07911 223345'].join('\n');
  const form = new FormData();
  form.append('file', new Blob([csv], { type: 'text/csv' }), 'roll.csv');
  const res = await fetch(`${base}/api${E(election)}/voters/import`, { method: 'POST', headers: { Authorization: `Bearer ${owner.token}` }, body: form });
  const { report } = (await res.json()) as { report: { imported: unknown[]; invalid: { row: number; reason: string }[] } };
  assert.equal(report.imported.length, 2);
  assert.deepEqual(report.invalid.map((r) => r.row), [4]);
  assert.match(report.invalid[0]!.reason, /with its country code/);
  const phones = (await prisma.voter.findMany({ where: { electionId: election.id }, orderBy: { membershipNumber: 'asc' } })).map((v) => [v.phone, v.phoneKey]);
  assert.deepEqual(phones, [['+447911223344', '+447911223344'], ['+2348033330001', '+2348033330001']]);
});

test('messages go to the checked international number', () => {
  assert.equal(dialableNumber({ phone: '+44 7911 123456', phoneKey: '+447911123456' }), '+447911123456');
  assert.equal(dialableNumber({ phone: '12-34', phoneKey: '1234' }), null, 'an old entry that is not a number is not messaged');
  assert.equal(dialableNumber({ phone: '0803 123 4567' }), '+2348031234567', 'rows without a key yet');
  assert.deepEqual(parsePhone('07911 123456', '234'), { kind: 'invalid' });
});
