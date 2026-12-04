/**
 * Refresh-token rotation with a short grace window (D-030): a request already carrying the previous token
 * (a reload during a refresh, two tabs) is not signed out, while an old token past the window, a signed-out
 * session and a reused token after logout are all refused. Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, PASSWORD, startServer, apiFor, makeUser, type Api } from './helpers';
import { hashToken } from '../src/lib/tokens';
import { REFRESH_ROTATION_GRACE_MS } from '../src/modules/auth/auth.service';

let server: Server;
let api: Api;
let email: string;
let userId: string;

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  const user = await makeUser({ fullName: 'Refresh Person' });
  email = user.email;
  userId = user.id;
});

after(async () => {
  server.close();
  await prisma.$disconnect();
});

/** The refresh token the server set, from the Set-Cookie header. */
function cookieToken(res: Response): string {
  const header = res.headers.getSetCookie().find((c) => c.startsWith('ida_refresh_token='));
  assert.ok(header, 'a refresh cookie is set');
  return decodeURIComponent(header.split(';')[0]!.split('=')[1]!);
}

const refreshWith = (token: string) => api('/auth/refresh', { method: 'POST', headers: { Cookie: `ida_refresh_token=${encodeURIComponent(token)}` } });

async function signIn(): Promise<string> {
  const res = await api('/auth/login', { method: 'POST', body: { email, password: PASSWORD } });
  assert.equal(res.status, 200);
  return cookieToken(res);
}

test('a request still carrying the previous refresh token within the grace window gets a session, not a sign-out', async () => {
  const first = await signIn();
  const a = await refreshWith(first);
  assert.equal(a.status, 200);
  const second = cookieToken(a);
  assert.notEqual(second, first, 'the token rotates');

  // The reload that raced the refresh: the browser never stored `second` and sends `first` again.
  const b = await refreshWith(first);
  assert.equal(b.status, 200, 'not signed out');
  const third = cookieToken(b);
  assert.notEqual(third, first);
  // Both successors work.
  assert.equal((await refreshWith(second)).status, 200);
  assert.equal((await refreshWith(third)).status, 200);
});

test('concurrent refreshes with the same token all succeed', async () => {
  const token = await signIn();
  const results = await Promise.all([refreshWith(token), refreshWith(token), refreshWith(token)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
});

test('the old token is refused once the grace window has passed, and reuse cannot extend the window', async () => {
  const first = await signIn();
  assert.equal((await refreshWith(first)).status, 200);
  const row = await prisma.session.findUniqueOrThrow({ where: { token: hashToken(first) } });
  assert.ok(row.rotatedAt, 'marked rotated');
  const window = row.expiresAt.getTime() - row.rotatedAt.getTime();
  assert.ok(window <= REFRESH_ROTATION_GRACE_MS, 'expiry cut down to the grace window');

  // Using it again inside the window does not push its expiry later.
  assert.equal((await refreshWith(first)).status, 200);
  const again = await prisma.session.findUniqueOrThrow({ where: { token: hashToken(first) } });
  assert.equal(again.expiresAt.getTime(), row.expiresAt.getTime());

  // Simulate the window passing.
  await prisma.session.update({ where: { id: row.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
  assert.equal((await refreshWith(first)).status, 401);
});

test('signing out also removes the rotated tokens it replaced; other devices stay signed in', async () => {
  const otherDevice = await signIn();
  const first = await signIn();
  const second = cookieToken(await refreshWith(first));

  const out = await api('/auth/logout', { method: 'POST', headers: { Cookie: `ida_refresh_token=${encodeURIComponent(second)}` } });
  assert.equal(out.status, 204);
  assert.equal((await refreshWith(second)).status, 401, 'the signed-out token');
  assert.equal((await refreshWith(first)).status, 401, 'the token it replaced, though still inside its grace window');
  assert.equal((await refreshWith(otherDevice)).status, 200, 'a separate device is untouched');
});

test('a deactivated account cannot use a rotated token inside the grace window', async () => {
  const first = await signIn();
  assert.equal((await refreshWith(first)).status, 200);
  await prisma.user.update({ where: { id: userId }, data: { isActive: false } });
  try {
    assert.equal((await refreshWith(first)).status, 401);
  } finally {
    await prisma.user.update({ where: { id: userId }, data: { isActive: true } });
  }
});

test('expired sessions are cleaned up when a new one is created', async () => {
  await prisma.session.create({ data: { userId, token: hashToken(`stale-${Date.now()}`), expiresAt: new Date(Date.now() - 60_000) } });
  await signIn();
  assert.equal(await prisma.session.count({ where: { userId, expiresAt: { lt: new Date() } } }), 0);
});
