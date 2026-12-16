// End-to-end smoke test against a RUNNING platform (local by default): API checks that follow the calls the
// UI makes, then a browser walk-through of the workspace, the platform console and the voter flow.
// See e2e/README.md. Never prints passwords, tokens or voting links.
import { chromium } from 'playwright-core';
import fs from 'node:fs';

const env = (k, d) => (process.env[k] ?? d ?? '').trim();
const WEB = env('E2E_WEB_URL', 'http://localhost:5173').replace(/\/+$/, '');
const API = env('E2E_API_URL', 'http://localhost:3001/api').replace(/\/+$/, '');
const EMAIL = env('E2E_EMAIL');
const PASSWORD = env('E2E_PASSWORD');
// Positional: "<API link>,<browser link>"; either may be empty (",<link>" tests only the browser voter).
const VOTE_LINKS = env('E2E_VOTE_LINKS').split(',').map((s) => s.trim());
const BROWSER = env('E2E_BROWSER', 'chrome'); // chrome | msedge | chromium (Playwright's own build)
const SKIP_BROWSER = env('E2E_SKIP_BROWSER') === '1';
const SHOTS = env('E2E_SCREENSHOTS', 'e2e-screenshots');

if (!EMAIL || !PASSWORD) {
  console.error('Set E2E_EMAIL and E2E_PASSWORD (an organisation owner who is also platform staff, e.g. the demo seed admin).');
  process.exit(2);
}
// It creates an election, changes platform settings and casts ballots: local targets only unless told otherwise.
const isLocal = (u) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(u);
if ((!isLocal(WEB) || !isLocal(API)) && env('E2E_ALLOW_REMOTE') !== '1') {
  console.error('Refusing to run against a non-local URL. This test changes data; set E2E_ALLOW_REMOTE=1 only for a disposable environment.');
  process.exit(2);
}

const results = [];
let failed = 0;
const record = (ok, label, extra = '') => {
  if (!ok) failed++;
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${extra ? `  — ${extra}` : ''}`);
};
async function step(label, fn, onFail) {
  try {
    record(true, label, (await fn()) ?? '');
  } catch (e) {
    record(false, label, String(e?.message ?? e).split('\n')[0].slice(0, 220));
    if (onFail) await onFail().catch(() => {});
  }
}
const must = (cond, message) => {
  if (!cond) throw new Error(message);
};
const tokenOf = (link) => link.split('/vote/')[1]?.split(/[?#]/)[0] ?? '';

// ---------------------------------------------------------------------------------------------------------
// 1. API
// ---------------------------------------------------------------------------------------------------------
let auth = null;
const call = (path, opts = {}) =>
  fetch(`${API}${path}`, {
    method: opts.method ?? 'GET',
    headers: { 'Content-Type': 'application/json', Origin: WEB, ...(auth ? { Authorization: `Bearer ${auth}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
const json = async (path, opts) => {
  const r = await call(path, opts);
  must(r.ok, `${opts?.method ?? 'GET'} ${path} → ${r.status}`);
  return r.status === 204 ? null : r.json();
};

let org = null;
let election = null;
await step('API: server ready', async () => must((await fetch(`${API}/health/ready`)).ok, 'not ready'));
await step('API: sign in (email in different letter case)', async () => {
  const r = await call('/auth/login', { method: 'POST', body: { email: EMAIL.toUpperCase(), password: PASSWORD } });
  must(r.status === 200, `status ${r.status}`);
  const body = await r.json();
  auth = body.accessToken;
  org = body.user.organizations.find((o) => o.organizationStatus === 'ACTIVE');
  must(org, 'the account has no active organisation');
  must(body.user.platformRole, 'the account is not platform staff (console checks need it)');
  return `${org.slug} · ${org.role}`;
});

if (org) {
  const O = `/orgs/${org.organizationId}`;
  await step('API: organisation profile and plan', async () => {
    const r = await json(O);
    must(r.organization.slug === org.slug && r.plan, 'profile or plan missing');
  });
  await step('API: elections list', async () => {
    const r = await json(`${O}/elections`);
    election = r.elections.find((e) => e.status === 'ACTIVE') ?? r.elections[0];
    must(election, 'no election');
    return `${r.elections.length} election(s)`;
  });
  if (election) {
    const E = `${O}/elections/${election.id}`;
    for (const [label, path] of [
      ['election detail', ''],
      ['results', '/results'],
      ['voters', '/voters?pageSize=20'],
      ['positions', '/positions'],
      ['candidates', '/candidates'],
      ['election audit', '/audit'],
      ['distribution channels', '/distribution/channels'],
      ['distribution campaigns', '/distribution/campaigns'],
    ]) {
      await step(`API: ${label}`, async () => void (await json(`${E}${path}`)));
    }
    await step('API: analytics carry eligibility and position turnout', async () => {
      const a = await json(`${E}/results`);
      must(typeof a.eligibleVoters === 'number' && a.positions.every((p) => typeof p.turnoutPct === 'number'), 'fields missing');
    });
    await step('API: send preview (no message is sent)', async () => {
      const p = await json(`${E}/distribution/preview`, { method: 'POST', body: { audience: 'NOT_SENT', channels: ['SMS'] } });
      must(typeof p.considered === 'number' && typeof p.willSend === 'number', 'unexpected preview');
      return `${p.willSend} of ${p.considered} would be sent`;
    });
    for (const format of ['pdf', 'xlsx', 'csv']) {
      await step(`API: summary report (${format})`, async () => {
        const r = await call(`${E}/reports/summary/${format}`);
        must(r.ok && (await r.arrayBuffer()).byteLength > 100, `status ${r.status}`);
      });
    }
    await step('API: no response contains a voting link', async () => {
      const bodies = await Promise.all(['/voters?pageSize=200', '/distribution/campaigns', '/audit'].map(async (p) => (await call(`${E}${p}`)).text()));
      must(!bodies.some((b) => /\/vote\/[A-Za-z0-9_-]{20,}/.test(b)), 'a voting link was returned');
    });
  }
  for (const [label, path] of [
    ['members', `${O}/members`],
    ['invitations', `${O}/invitations`],
    ['organisation audit', `${O}/audit`],
    ['certified result records', `${O}/certified-results`],
    ['email settings', `${O}/email-settings`],
  ]) {
    await step(`API: ${label}`, async () => void (await json(path)));
  }
  await step('API: create an election (as "New election" does)', async () => {
    const r = await call(`${O}/elections`, { method: 'POST', body: { title: `E2E check ${new Date().toISOString().slice(0, 16)}`, year: new Date().getUTCFullYear() } });
    must(r.status === 201, `status ${r.status}`);
  });
  for (const path of ['/platform/overview', '/platform/organizations', '/platform/activity', '/platform/messaging', '/platform/settings', '/platform/health', '/public/platform']) {
    await step(`API: ${path}`, async () => void (await json(path)));
  }
}

const apiVoteLink = VOTE_LINKS[0];
if (apiVoteLink) {
  const t = tokenOf(apiVoteLink);
  await step('API voter: resolve, ballot and cast with a voting link', async () => {
    auth = null; // voters have no account
    must((await call(`/voters/token/${t}/resolve`)).ok, 'resolve failed');
    const ballot = await json(`/voting/ballot/${t}`);
    must(ballot.positions?.length > 0, 'empty ballot');
    const selections = ballot.positions.map((p) => ({ positionId: p.id, candidateIds: p.candidates.slice(0, 1).map((c) => c.id) }));
    const cast = await call(`/voting/cast/${t}`, { method: 'POST', body: { selections } });
    must(cast.ok, `cast → ${cast.status}`);
    const again = await call(`/voting/cast/${t}`, { method: 'POST', body: { selections } });
    must(again.status === 410 || again.status === 409, `second cast → ${again.status}`);
    return 'ballot recorded once; a second cast is refused';
  });
} else {
  record(true, 'API voter flow skipped (set E2E_VOTE_LINKS to test it)');
}

// ---------------------------------------------------------------------------------------------------------
// 2. Browser
// ---------------------------------------------------------------------------------------------------------
if (!SKIP_BROWSER && org) {
  fs.mkdirSync(SHOTS, { recursive: true });
  const problems = [];
  const browser = await chromium.launch(BROWSER === 'chromium' ? { headless: true } : { channel: BROWSER, headless: true });
  let current = null;
  let shotNo = 0;
  const shot = (name) => current?.screenshot({ path: `${SHOTS}/${String(++shotNo).padStart(2, '0')}-${name}.png`, fullPage: true });
  const onFail = () => shot('FAIL');

  async function open(viewport) {
    const ctx = await browser.newContext({ viewport });
    const page = await ctx.newPage();
    current = page;
    page.on('console', (m) => {
      const t = m.text();
      if (t.includes('status of 401')) return; // the signed-out session check before sign-in
      if (m.location().url.endsWith('/public/invitations/preview')) return; // the made-up invitation is refused
      if (m.type() === 'error' || t.includes('[Icon] no mapping')) problems.push(`${page.url()} :: ${t.slice(0, 200)}`);
    });
    page.on('pageerror', (e) => problems.push(`${page.url()} :: ${e.message.slice(0, 200)}`));
    page.on('response', (r) => r.url().includes('/api/') && r.status() >= 500 && problems.push(`HTTP ${r.status()} ${r.url()}`));
    return { ctx, page };
  }
  async function signIn(page) {
    await page.goto(`${WEB}/admin/login`);
    await page.locator('input[type="email"]').fill(EMAIL);
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.getByRole('button', { name: /sign in/i }).click();
    await page.waitForURL(/\/o\/[^/]+\/dashboard$/, { timeout: 20000 });
  }
  const noOverflow = async (page) => {
    const px = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    must(px <= 2, `horizontal overflow ${px}px`);
  };

  const PAGES = ['dashboard', 'elections', 'results', 'positions', 'candidates', 'voters', 'distribution', 'reports', 'audit', 'organization', 'members', 'settings'];
  for (const [label, viewport] of [['desktop', { width: 1366, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const { ctx, page } = await open(viewport);
    // Pages people open without signing in. The made-up secrets are refused by the API, which is the point.
    const secret = 'e2e-made-up-secret-000000000000';
    for (const [path, heading] of [
      ['/admin/forgot-password', 'Forgot your password?'],
      [`/admin/reset-password#${secret}`, 'Choose a new password'],
      ['/admin/reset-password', 'This link is incomplete'],
      [`/invite#${secret}`, 'This invitation can’t be used'],
      ['/register', null],
    ]) {
      await step(`${label}: signed out, ${path.replace(secret, '<secret>')}`, async () => {
        await page.goto('about:blank'); // a change after '#' alone would not reload the page
        await page.goto(`${WEB}${path}`);
        const h1 = page.locator('h1').first();
        await h1.waitFor({ timeout: 15000 });
        await page.waitForLoadState('networkidle');
        const title = await h1.innerText();
        must(heading ? title === heading : title !== 'Something went wrong', `heading was "${title}"`);
        await noOverflow(page);
      }, onFail);
    }
    let signedIn = false;
    await step(`${label}: sign in lands on /o/${org.slug}/dashboard`, async () => {
      await signIn(page);
      signedIn = true;
    }, onFail);
    if (!signedIn) {
      await ctx.close();
      continue;
    }
    for (const p of PAGES) {
      await step(`${label}: /o/${org.slug}/${p}`, async () => {
        await page.goto(`${WEB}/o/${org.slug}/${p}`);
        await page.locator('main h1').first().waitFor({ timeout: 15000 });
        await page.waitForLoadState('networkidle');
        await noOverflow(page);
        await shot(`${label}-${p}`);
      }, onFail);
    }
    for (const p of ['', '/organizations', '/activity', '/users', '/staff', '/audit', '/settings']) {
      await step(`${label}: /platform${p}`, async () => {
        await page.goto(`${WEB}/platform${p}`);
        await page.locator('main h1').first().waitFor({ timeout: 15000 });
        await page.waitForLoadState('networkidle');
        await noOverflow(page);
        await shot(`${label}-console${p.replace('/', '-') || '-overview'}`);
      }, onFail);
    }
    if (label === 'desktop') {
      await step('old /admin/voters address redirects into the workspace', async () => {
        await page.goto(`${WEB}/admin/voters`);
        await page.waitForURL(new RegExp(`/o/${org.slug}/voters$`), { timeout: 10000 });
      }, onFail);
      await step('an unknown organisation address shows "Organization not found"', async () => {
        await page.goto(`${WEB}/o/no-such-organisation-e2e/dashboard`);
        await page.getByText('Organization not found').waitFor({ timeout: 10000 });
      }, onFail);
      await step('reloading during the session refresh keeps the person signed in (5 times)', async () => {
        for (let i = 0; i < 5; i++) {
          const sent = page.waitForRequest((r) => r.url().endsWith('/auth/refresh'), { timeout: 15000 });
          await page.goto(`${WEB}/o/${org.slug}/dashboard`, { waitUntil: 'commit' });
          await sent;
          await page.reload({ waitUntil: 'commit' });
          await page.waitForURL(/\/(o\/[^/]+\/dashboard|admin\/login)$/, { timeout: 20000 });
          await page.waitForLoadState('networkidle');
          must(!page.url().endsWith('/admin/login'), `signed out on attempt ${i + 1}`);
        }
      }, onFail);
      await step('schedule fields name the organisation time zone', async () => {
        await page.goto(`${WEB}/o/${org.slug}/settings`);
        await page.getByText(/organisation’s time zone/).waitFor({ timeout: 15000 });
      }, onFail);
      await step('platform announcement appears in the workspace, then is cleared', async () => {
        const text = `E2E notice ${Date.now()}`;
        await page.goto(`${WEB}/platform/settings`);
        await page.getByLabel('Workspace announcement').fill(text);
        await page.getByRole('button', { name: 'Save settings' }).click();
        await page.getByText('Platform settings saved').waitFor();
        await page.goto(`${WEB}/o/${org.slug}/dashboard`);
        await page.getByText(text).waitFor({ timeout: 15000 });
        await page.goto(`${WEB}/platform/settings`);
        await page.getByLabel('Workspace announcement').fill('');
        await page.getByRole('button', { name: 'Save settings' }).click();
        await page.getByText('Platform settings saved').waitFor();
      }, onFail);
    }
    await ctx.close();
  }

  const browserVoteLink = VOTE_LINKS[1];
  if (browserVoteLink) {
    const { ctx, page } = await open({ width: 390, height: 844 });
    await step('phone voter: from the link to "vote is recorded"', async () => {
      await page.goto(browserVoteLink);
      for (let i = 0; i < 20; i++) {
        if (await page.getByText('vote is recorded').count()) break;
        // The final confirmation ("Yes, cast my vote"), shown over the review page.
        const confirm = page.getByRole('button', { name: /^yes, cast/i });
        if (await confirm.count()) {
          await confirm.first().click();
          break;
        }
        if (new URL(page.url()).pathname.startsWith('/vote/select')) {
          const option = page.locator('[role="radio"], input[type="radio"], input[type="checkbox"]').first();
          if (await option.count()) await option.click({ force: true });
        }
        const next = page.getByRole('button', { name: /^(yes, this is me|next|review|cast)/i }).first();
        await next.waitFor({ timeout: 10000 });
        await next.click();
        await page.waitForLoadState('networkidle');
        await page.waitForTimeout(400); // let the confirmation sheet open
      }
      await page.getByText('vote is recorded').waitFor({ timeout: 20000 });
      await noOverflow(page);
      await shot('phone-voter-recorded');
    }, onFail);
    await ctx.close();
  } else {
    record(true, 'browser voter flow skipped (give a second link in E2E_VOTE_LINKS to test it)');
  }

  await browser.close();
  record(problems.length === 0, 'no console errors, page errors or server errors', problems.length ? `${problems.length}: ${[...new Set(problems)].slice(0, 3).join(' | ')}` : '');
}

console.log(results.join('\n'));
console.log(`\n${results.length - failed} passed, ${failed} failed${SKIP_BROWSER ? ' (browser skipped)' : `; screenshots in ${SHOTS}/`}`);
process.exitCode = failed ? 1 : 0;
