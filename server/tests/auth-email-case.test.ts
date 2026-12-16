/**
 * Sign-in and password reset match the email address regardless of letter case (D-031), and the database
 * allows only one account per email ignoring case (D-034). Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, PASSWORD, startServer, apiFor, uniq, type Api } from './helpers';
import { hashPassword } from '../src/lib/password';
import { requestPasswordReset } from '../src/modules/auth/auth.service';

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

// A distinct client address per attempt (trust proxy = 1), so the sign-in limit does not cut the file short.
let client = 0;
const signIn = (email: string, password = PASSWORD) =>
  api('/auth/login', { method: 'POST', headers: { 'X-Forwarded-For': `203.0.113.${(client++ % 250) + 1}` }, body: { email, password } });

async function account(email: string, password = PASSWORD, fullName = 'Case Person') {
  return prisma.user.create({ data: { email, fullName, passwordHash: await hashPassword(password) } });
}

test('sign-in ignores letter case and surrounding spaces', async () => {
  const email = `${uniq('mixed')}@example.test`;
  await account(email);
  for (const typed of [email, email.toUpperCase(), `  ${email.replace(/^m/, 'M')}  `]) {
    const res = await signIn(typed);
    assert.equal(res.status, 200, typed);
  }
  assert.equal((await signIn(email.toUpperCase(), 'a-wrong-password-here')).status, 401);
});

test('a legacy mixed-case account signs in with the address in lowercase', async () => {
  const stored = `Legacy.${uniq('Officer')}@Example.TEST`;
  await account(stored);
  assert.equal((await signIn(stored.toLowerCase())).status, 200);
});

test('no two accounts may share an email ignoring letter case (D-034)', async () => {
  const local = uniq('twin');
  await account(`${local}@example.test`);
  await assert.rejects(account(`${local.toUpperCase()}@example.test`), /Unique constraint/);
  await assert.rejects(account(`${local}@EXAMPLE.test`), /Unique constraint/);
});

test('password reset reaches the account whatever the letter case', async () => {
  const single = `${uniq('reset')}@example.test`;
  await account(single);
  assert.ok(await requestPasswordReset(single.toUpperCase()));
  assert.equal(await requestPasswordReset(`nobody-${single}`), null);
});

test('a deactivated account cannot sign in in any case', async () => {
  const email = `${uniq('inactive')}@example.test`;
  await prisma.user.create({ data: { email, fullName: 'Old', isActive: false, passwordHash: await hashPassword(PASSWORD) } });
  assert.equal((await signIn(email.toUpperCase())).status, 401);
});
