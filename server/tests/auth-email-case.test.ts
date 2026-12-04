/**
 * Sign-in and password reset match the email address regardless of letter case (D-031), including
 * accounts carried over from the original system that differ only by case. Synthetic data only.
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

test('accounts differing only by case: the exact spelling wins, else the one whose password matches', async () => {
  const local = uniq('twin');
  const lower = `${local}@example.test`;
  const upper = `${local.toUpperCase()}@example.test`;
  const a = await account(lower, 'password-of-the-lower-one', 'Lower Twin');
  const b = await account(upper, 'password-of-the-upper-one', 'Upper Twin');

  const exact = await signIn(lower, 'password-of-the-lower-one');
  assert.equal(exact.status, 200);
  assert.equal(((await exact.json()) as { user: { id: string } }).user.id, a.id);
  // The exact spelling is the account; the other twin's password does not open it.
  assert.equal((await signIn(lower, 'password-of-the-upper-one')).status, 401);

  // A third spelling matches neither exactly: the password decides.
  const mixed = `${local.charAt(0).toUpperCase()}${local.slice(1)}@example.test`;
  const byPassword = await signIn(mixed, 'password-of-the-upper-one');
  assert.equal(byPassword.status, 200);
  assert.equal(((await byPassword.json()) as { user: { id: string } }).user.id, b.id);
  assert.equal((await signIn(mixed, 'neither-password-at-all')).status, 401);

  // Same password on both and no exact spelling: ambiguous, refused like a wrong password.
  const local2 = uniq('same');
  await account(`${local2}@example.test`, 'one-shared-password-here');
  await account(`${local2.toUpperCase()}@example.test`, 'one-shared-password-here');
  const ambiguousSpelling = `${local2.charAt(0).toUpperCase()}${local2.slice(1)}@example.test`;
  assert.equal((await signIn(ambiguousSpelling, 'one-shared-password-here')).status, 401);
});

test('a deactivated twin is ignored', async () => {
  const local = uniq('inactive');
  await prisma.user.create({ data: { email: `${local.toUpperCase()}@example.test`, fullName: 'Old', isActive: false, passwordHash: await hashPassword(PASSWORD) } });
  await account(`${local}@example.test`);
  assert.equal((await signIn(`${local.toUpperCase()}@example.test`)).status, 200, 'the only active account matches');
});

test('password reset: any case reaches a single account; with case twins only the exact spelling gets a link', async () => {
  const single = `${uniq('reset')}@example.test`;
  await account(single);
  assert.ok(await requestPasswordReset(single.toUpperCase()));

  const local = uniq('resettwin');
  await account(`${local}@example.test`);
  await account(`${local.toUpperCase()}@example.test`);
  assert.ok(await requestPasswordReset(`${local}@example.test`), 'exact spelling');
  const mixed = `${local.charAt(0).toUpperCase()}${local.slice(1)}@example.test`;
  assert.equal(await requestPasswordReset(mixed), null, 'no arbitrary twin is chosen');
  // The public answer is identical either way.
  const res = await api('/auth/forgot-password', { method: 'POST', body: { email: mixed } });
  const known = await api('/auth/forgot-password', { method: 'POST', body: { email: single } });
  assert.equal(res.status, known.status);
});
