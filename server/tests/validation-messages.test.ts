/** Validation messages shown to people are plain language and name the field (zod 4 upgrade, D-025). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { z } from 'zod';
import { prisma, startServer, apiFor, makeOrg, makeMember, makeElection, E, type Api } from './helpers';
import { fieldLabel } from '../src/lib/validationMessages';

let server: Server;
let api: Api;

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

const first = (schema: z.ZodType, input: unknown) => {
  const r = schema.safeParse(input);
  assert.equal(r.success, false);
  return r.error!.issues[0].message;
};

test('field labels read naturally', () => {
  assert.equal(fieldLabel(['contactEmail']), 'Contact email');
  assert.equal(fieldLabel(['selections', 0, 'positionId']), 'Position id');
  assert.equal(fieldLabel(['default_country_code']), 'Default country code');
  assert.equal(fieldLabel([]), 'This value');
});

test('built-in messages are replaced, schema-written messages are kept', () => {
  const s = z.object({
    name: z.string().min(2),
    title: z.string().min(1),
    year: z.coerce.number().int().min(2000),
    email: z.string().email(),
    website: z.string().url(),
    list: z.array(z.string()).max(2),
    kind: z.enum(['A', 'B']),
    positionId: z.string().uuid('A valid position must be selected'),
  });
  const ok = { name: 'Ok', title: 'T', year: 2026, email: 'a@b.test', website: 'https://x.test', list: [], kind: 'A', positionId: crypto.randomUUID() };
  assert.equal(first(s, { ...ok, name: undefined }), 'Name is required.');
  assert.equal(first(s, { ...ok, name: 'a' }), 'Name must be at least 2 characters.');
  assert.equal(first(s, { ...ok, title: '' }), 'Title is required.');
  assert.equal(first(s, { ...ok, year: 'abc' }), 'Year must be a number.');
  assert.equal(first(s, { ...ok, year: 1990 }), 'Year must be at least 2000.');
  assert.equal(first(s, { ...ok, email: 'nope' }), 'Email must be a valid email address.');
  assert.equal(first(s, { ...ok, website: 'nope' }), 'Website must be a valid web address (https://…).');
  assert.equal(first(s, { ...ok, list: ['a', 'b', 'c'] }), 'List can have at most 2 items.');
  assert.equal(first(s, { ...ok, kind: 'C' }), 'Kind must be one of: A, B.');
  assert.equal(first(s, { ...ok, positionId: 'x' }), 'A valid position must be selected', 'a message written in the schema wins');
  assert.equal(first(s.strict(), { ...ok, slug: 'x' }), 'Unexpected field: slug.');
});

test('the running API returns the plain-language message', async () => {
  const login = await api('/auth/login', { method: 'POST', body: { password: 'x' } });
  assert.equal(login.status, 400);
  assert.equal(((await login.json()) as { message: string }).message, 'Email is required.');

  const org = await makeOrg();
  const owner = await makeMember(org.id, 'ORG_OWNER');
  const patch = await api(`/orgs/${org.id}`, { method: 'PATCH', token: owner.token, body: { slug: 'taken' } });
  assert.equal(((await patch.json()) as { message: string }).message, 'Unexpected field: slug.');

  const { election } = await makeElection(org.id);
  const pos = await api(`${E(election)}/positions`, { method: 'POST', token: owner.token, body: { title: 'Treasurer', maxSelections: 0 } });
  assert.equal(pos.status, 400);
  assert.equal(((await pos.json()) as { message: string }).message, 'Max selections must be at least 1.');
});
