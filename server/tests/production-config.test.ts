/** Production settings are checked before the server starts. No database needed. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkProductionConfig } from '../src/lib/productionConfig';

const good = {
  DATABASE_URL: 'postgresql://example',
  JWT_SECRET: 'j'.repeat(64),
  TOKEN_ENCRYPTION_KEY: 'a1'.repeat(32),
  CLIENT_URL: 'https://app.example.org',
  VOTING_LINK_BASE_URL: 'https://app.example.org',
  COOKIE_SAME_SITE: 'strict',
};
const errorsFor = (change: Record<string, string | undefined>) => checkProductionConfig({ ...good, ...change }).errors;

test('complete settings pass, and features that are off are warnings only', () => {
  const report = checkProductionConfig(good);
  assert.deepEqual(report.errors, []);
  assert.ok(report.warnings.some((w) => w.startsWith('Email is off')));
});

test('voting links can never fall back to localhost or a malformed address', () => {
  for (const name of ['VOTING_LINK_BASE_URL', 'CLIENT_URL']) {
    for (const bad of [undefined, '', 'http://localhost:5173', 'https://localhost', 'http://app.example.org', 'https://app.example.org/', 'app.example.org']) {
      assert.equal(errorsFor({ [name]: bad }).length, 1, `${name}=${bad}`);
    }
  }
});

test('placeholder or malformed secrets and cookie settings are refused', () => {
  assert.equal(errorsFor({ JWT_SECRET: 'replace-with-a-long-random-secret-value' }).length, 1);
  assert.equal(errorsFor({ JWT_SECRET: undefined }).length, 1);
  assert.equal(errorsFor({ TOKEN_ENCRYPTION_KEY: 'z'.repeat(64) }).length, 1);
  assert.equal(errorsFor({ COOKIE_SAME_SITE: '' }).length, 1);
});

test('a channel that is switched on needs its credentials; values are never printed', () => {
  assert.equal(errorsFor({ EMAIL_PROVIDER: 'resend' }).length, 2);
  assert.equal(errorsFor({ SMS_ENABLED: 'true' }).length, 4);
  const leaky = JSON.stringify(checkProductionConfig({ ...good, JWT_SECRET: 'short-secret', CLIENT_URL: 'http://private.example' }));
  assert.ok(!leaky.includes('short-secret') && !leaky.includes('private.example'));
});
