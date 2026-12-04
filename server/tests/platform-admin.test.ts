/**
 * Phase 3 completion (platform settings, users, activity and messaging monitoring, billing placeholders)
 * and Phase 10 (eligibility, position-level turnout, certified result records). Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { prisma, startServer, apiFor, makeUser, makeOrg, makeMember, tokenFor, makeElection, makeVoter, uniq, E, type Api } from './helpers';
import { invalidatePlatformSettings } from '../src/modules/platform/platform.settings';

let server: Server;
let api: Api;
let superUser: { id: string; fullName: string };
let superTok: string;
let adminTok: string;
let supportTok: string;
let owner: { token: string; user: { id: string } };
let orgId: string;
let voterName: string;

before(async () => {
  const s = await startServer();
  server = s.server;
  api = apiFor(s.base);
  superUser = await makeUser({ platformRole: 'PLATFORM_SUPER_ADMIN', fullName: 'Settings Super' });
  superTok = tokenFor(superUser);
  adminTok = tokenFor(await makeUser({ platformRole: 'PLATFORM_ADMIN' }));
  supportTok = tokenFor(await makeUser({ platformRole: 'PLATFORM_SUPPORT' }));
  const org = await makeOrg({ name: 'Monitored Org' });
  orgId = org.id;
  owner = await makeMember(org.id, 'ORG_OWNER', 'Monitored Owner');
  const { election } = await makeElection(org.id, { status: 'ACTIVE' });
  voterName = `Hidden Voter ${uniq('v')}`;
  const voter = await makeVoter(election, voterName);
  await prisma.messageLog.create({
    data: { electionId: election.id, organizationId: org.id, voterId: voter.id, channel: 'SMS', toNumber: '+2348012345678', status: 'failed', errorCode: 'TEST_FAILURE', errorMessage: `could not reach ${voterName}`, provider: 'capture' },
  });
});

after(async () => {
  await prisma.platformSettings.update({ where: { id: 'platform' }, data: { registrationOpen: true, supportEmail: null, announcement: null } });
  invalidatePlatformSettings();
  server.close();
  await prisma.$disconnect();
});

test('platform settings: staff may read, only super admins change them, and every change is audited', async () => {
  for (const tok of [superTok, adminTok, supportTok]) assert.equal((await api('/platform/settings', { token: tok })).status, 200);
  assert.equal((await api('/platform/settings', { token: owner.token })).status, 403, 'organisation owners are not platform staff');
  assert.equal((await api('/platform/settings', { method: 'PUT', token: adminTok, body: { announcement: 'x' } })).status, 403);
  assert.equal((await api('/platform/settings', { method: 'PUT', token: superTok, body: { unknownField: true } })).status, 400, 'strict body');
  assert.equal((await api('/platform/settings', { method: 'PUT', token: superTok, body: { supportEmail: 'not-an-email' } })).status, 400);

  const res = await api('/platform/settings', { method: 'PUT', token: superTok, body: { supportEmail: 'help@platform.test', announcement: 'Maintenance on Sunday 02:00 UTC' } });
  assert.equal(res.status, 200);
  const { settings } = (await res.json()) as { settings: { supportEmail: string; announcement: string; updatedBy: string } };
  assert.equal(settings.supportEmail, 'help@platform.test');
  assert.equal(settings.updatedBy, 'Settings Super');

  const info = (await (await api('/public/platform')).json()) as { supportEmail: string; announcement: string; registrationOpen: boolean };
  assert.deepEqual(info, { registrationOpen: true, supportEmail: 'help@platform.test', announcement: 'Maintenance on Sunday 02:00 UTC' });

  const audit = await prisma.auditLog.findFirst({ where: { action: 'PLATFORM_SETTINGS_UPDATED', actorId: superUser.id }, orderBy: { timestamp: 'desc' } });
  assert.ok(audit);
  assert.equal(audit.organizationId, null, 'a platform event, not an organisation event');
  assert.deepEqual((audit.metadata as { changed: string[] }).changed.sort(), ['announcement', 'supportEmail']);

  // Clearing with an empty string stores null.
  const cleared = (await (await api('/platform/settings', { method: 'PUT', token: superTok, body: { announcement: '' } })).json()) as { settings: { announcement: string | null } };
  assert.equal(cleared.settings.announcement, null);
});

test('closing registration in settings removes the public registration endpoint; the environment can force it closed', async () => {
  const register = () =>
    api('/public/organizations/register', {
      method: 'POST',
      body: { name: 'Closed Reg Org', slug: uniq('closed').toLowerCase().slice(0, 40), type: 'CLUB', contactEmail: 'c@example.test', owner: { email: `${uniq('o')}@example.test`, fullName: 'X', password: 'a-very-long-password' } },
    });
  assert.equal((await api('/platform/settings', { method: 'PUT', token: superTok, body: { registrationOpen: false } })).status, 200);
  assert.deepEqual(await (await api('/public/registration')).json(), { enabled: false });
  assert.equal((await register()).status, 404);
  const health = (await (await api('/platform/health', { token: adminTok })).json()) as { publicRegistration: boolean };
  assert.equal(health.publicRegistration, false);

  assert.equal((await api('/platform/settings', { method: 'PUT', token: superTok, body: { registrationOpen: true } })).status, 200);
  assert.deepEqual(await (await api('/public/registration')).json(), { enabled: true });

  process.env.PUBLIC_REGISTRATION_ENABLED = 'false';
  try {
    assert.deepEqual(await (await api('/public/registration')).json(), { enabled: false }, 'the environment switch wins');
    const s = (await (await api('/platform/settings', { token: superTok })).json()) as { settings: { registrationOpen: boolean; registrationForcedClosed: boolean } };
    assert.deepEqual([s.settings.registrationOpen, s.settings.registrationForcedClosed], [true, true]);
  } finally {
    delete process.env.PUBLIC_REGISTRATION_ENABLED;
  }
});

test('organisation workspaces can read platform settings and their own plan, but never write them', async () => {
  const { runAsTenant } = await import('../src/lib/tenantContext');
  await runAsTenant(orgId, async () => {
    assert.ok(await prisma.platformSettings.findUnique({ where: { id: 'platform' } }), 'settings are readable in a tenant scope');
    assert.ok((await prisma.plan.count()) >= 1);
    await assert.rejects(prisma.platformSettings.update({ where: { id: 'platform' }, data: { announcement: 'hijack' } }), 'no write grant for the tenant role');
  });
  const other = await makeOrg();
  const free = await prisma.plan.findFirstOrThrow({ where: { isDefault: true } });
  await prisma.organizationSubscription.create({ data: { organizationId: other.id, planId: free.id } });
  await runAsTenant(orgId, async () => {
    assert.equal(await prisma.organizationSubscription.count({ where: { organizationId: other.id } }), 0, 'another organisation’s subscription is invisible');
  });
});

test('organisation detail shows the plan (billing placeholder: default plan, nothing charged)', async () => {
  const detail = (await (await api(`/platform/organizations/${orgId}`, { token: supportTok })).json()) as { plan: { code: string; isDefault: boolean }; emailMode: string };
  assert.deepEqual(detail.plan, { code: 'free', name: 'Free', status: 'ACTIVE', isDefault: true });
  assert.equal(detail.emailMode, 'PLATFORM');
});

test('activity and messaging monitoring are counts only and never reveal voters or message content', async () => {
  for (const p of ['/platform/activity', '/platform/messaging']) {
    assert.equal((await api(p)).status, 401);
    assert.equal((await api(p, { token: owner.token })).status, 403);
    const res = await api(p, { token: supportTok });
    assert.equal(res.status, 200, p);
    const text = await res.text();
    for (const leak of [voterName, '+2348012345678', 'could not reach']) assert.ok(!text.includes(leak), `${p} leaks ${leak}`);
  }
  const activity = (await (await api('/platform/activity?days=7', { token: adminTok })).json()) as { series: { day: string; messagesFailed: number }[]; runningElectionsTotal: number; runningElections: { running: number }[] };
  assert.equal(activity.series.length, 7);
  assert.equal(activity.series.at(-1)!.day, new Date().toISOString().slice(0, 10), 'days are UTC days, ending today');
  assert.ok(activity.series.at(-1)!.messagesFailed >= 1);
  assert.equal(activity.runningElectionsTotal, await prisma.election.count({ where: { status: 'ACTIVE' } }));
  assert.ok(activity.runningElections.length <= 20 && activity.runningElections.every((r) => r.running >= 1));
  assert.equal((await api('/platform/activity?days=500', { token: adminTok })).status, 400);

  const messaging = (await (await api('/platform/messaging', { token: adminTok })).json()) as { channels: { channel: string }[]; topFailures: { errorCode: string; count: number }[]; email: { configured: boolean } };
  assert.deepEqual(messaging.channels.map((c) => c.channel), ['SMS', 'WHATSAPP', 'EMAIL']);
  assert.ok(messaging.topFailures.some((f) => f.errorCode === 'TEST_FAILURE'));
  assert.equal(typeof messaging.email.configured, 'boolean');
});

test('users: super admins search every account and can deactivate one, which signs it out everywhere', async () => {
  assert.equal((await api('/platform/users', { token: adminTok })).status, 403, 'only super admins manage users');
  const target = await makeMember(orgId, 'ELECTION_OFFICER', `Deactivate Me ${uniq('u')}`);
  await prisma.session.create({ data: { userId: target.user.id, token: uniq('session'), expiresAt: new Date(Date.now() + 3_600_000) } });

  const list = (await (await api(`/platform/users?search=${encodeURIComponent(target.user.fullName)}`, { token: superTok })).json()) as {
    users: { id: string; memberships: { organizationName: string; role: string }[] }[];
    total: number;
  };
  assert.equal(list.total, 1);
  assert.deepEqual(list.users[0]!.memberships.map((m) => [m.organizationName, m.role]), [['Monitored Org', 'ELECTION_OFFICER']]);
  assert.ok(!JSON.stringify(list).includes('passwordHash'));

  assert.equal((await api(`/orgs/${orgId}`, { token: target.token })).status, 200);
  const off = await api(`/platform/users/${target.user.id}/status`, { method: 'POST', token: superTok, body: { isActive: false, reason: 'Compromised account' } });
  assert.equal(off.status, 200);
  assert.equal(await prisma.session.count({ where: { userId: target.user.id } }), 0, 'sessions are deleted');
  assert.equal((await api(`/orgs/${orgId}`, { token: target.token })).status, 401, 'an existing access token stops working at once');
  const audit = await prisma.auditLog.findFirst({ where: { action: 'USER_DEACTIVATED', targetId: target.user.id } });
  assert.equal((audit?.metadata as { reason: string }).reason, 'Compromised account');

  assert.equal((await api(`/platform/users/${target.user.id}/status`, { method: 'POST', token: superTok, body: { isActive: true } })).status, 200);
  assert.equal((await api(`/orgs/${orgId}`, { token: target.token })).status, 200, 'reactivation restores the same access');
  assert.ok(await prisma.auditLog.findFirst({ where: { action: 'USER_REACTIVATED', targetId: target.user.id } }));
});

test('users: nobody deactivates themselves, and the last active super admin cannot be deactivated', async () => {
  assert.equal((await api(`/platform/users/${superUser.id}/status`, { method: 'POST', token: superTok, body: { isActive: false } })).status, 409);
  // Over the API the actor is itself an active super admin, so the target is never the last one. The
  // service still refuses it (defence in depth): exercised directly with every other super admin inactive.
  const { setUserActive } = await import('../src/modules/platform/platform.monitoring');
  const others = await prisma.user.findMany({ where: { platformRole: 'PLATFORM_SUPER_ADMIN', isActive: true, id: { not: superUser.id } }, select: { id: true } });
  await prisma.user.updateMany({ where: { id: { in: others.map((o) => o.id) } }, data: { isActive: false } });
  try {
    await assert.rejects(setUserActive(superUser.id, false, undefined, { id: 'system-check', fullName: 'Check', role: 'PLATFORM_SUPER_ADMIN' }), /at least one active platform super admin/);
  } finally {
    await prisma.user.updateMany({ where: { id: { in: others.map((o) => o.id) } }, data: { isActive: true } });
  }
});

test('analytics: eligible voters, voters not yet voted and position-level turnout', async () => {
  const { election, position } = await makeElection(orgId, { status: 'ACTIVE' });
  const voters = await Promise.all([1, 2, 3, 4].map((i) => makeVoter(election, `Turnout Voter ${i}`)));
  await prisma.voter.update({ where: { id: voters[3]!.id }, data: { isActive: false } });
  await prisma.voter.update({ where: { id: voters[0]!.id }, data: { votingStatus: 'VOTED' } });
  await prisma.voter.update({ where: { id: voters[1]!.id }, data: { votingStatus: 'VOTED' } });
  // Two ballots cast; one of them left the Chair position blank.
  await prisma.electionTally.create({ data: { electionId: election.id, ballotsCast: 2 } });
  await prisma.positionTally.update({ where: { positionId: position.id }, data: { abstentions: 1 } });

  const res = await api(`${E(election)}/results`, { token: owner.token });
  assert.equal(res.status, 200);
  const body = (await res.json()) as { analytics?: Record<string, unknown> } & Record<string, unknown>;
  const a = (body.analytics ?? body) as { registeredVoters: number; eligibleVoters: number; eligibleNotVoted: number; ballotsCast: number; positions: { ballotsWithChoice: number; turnoutPct: number }[] };
  assert.equal(a.registeredVoters, 4);
  assert.equal(a.eligibleVoters, 3);
  assert.equal(a.eligibleNotVoted, 1);
  assert.equal(a.positions[0]!.ballotsWithChoice, 1);
  assert.equal(a.positions[0]!.turnoutPct, 25);

  const csv = await (await api(`${E(election)}/reports/participation/csv`, { token: owner.token })).text();
  assert.match(csv, /Eligible Voters,3/);
  assert.match(csv, /Position Turnout %/);
  assert.match(csv, /Chair,1,1,25%/);
  const summary = await (await api(`${E(election)}/reports/summary/csv`, { token: owner.token })).text();
  assert.match(summary, /Eligible Voters Not Yet Voted,1/);
  for (const name of voters.map((v) => v.fullName)) assert.ok(!csv.includes(name) && !summary.includes(name), 'no voter names in reports');
});

test('certified result records: listed per organisation; results certified earlier gain position turnout on read, unchanged in storage', async () => {
  assert.equal((await api(`/orgs/${orgId}/certified-results`)).status, 401);
  const { election } = await makeElection(orgId, { status: 'ACTIVE', title: 'Certified Election' });
  await makeVoter(election, 'Certified Voter');
  assert.equal((await api(`${E(election)}/close`, { method: 'POST', token: owner.token })).status, 200);

  const list = (await (await api(`/orgs/${orgId}/certified-results`, { token: owner.token })).json()) as { records: { electionId: string; title: string; certifiedBy: string | null; registeredVoters: number; positions: number }[] };
  const record = list.records.find((r) => r.electionId === election.id);
  assert.ok(record);
  assert.equal(record.title, 'Certified Election');
  assert.equal(record.certifiedBy, 'Monitored Owner');
  assert.deepEqual([record.registeredVoters, record.positions], [1, 1]);

  // Another organisation's member sees none of this organisation's records.
  const stranger = await makeMember((await makeOrg()).id, 'ORG_OWNER');
  assert.equal((await api(`/orgs/${orgId}/certified-results`, { token: stranger.token })).status, 404);

  // A snapshot certified before position turnout existed (fields removed): read adds them, storage untouched.
  const snap = await prisma.electionResultSnapshot.findUniqueOrThrow({ where: { electionId: election.id } });
  const data = snap.data as { positions: Record<string, unknown>[] };
  for (const p of data.positions) {
    delete p.ballotsWithChoice;
    delete p.turnoutPct;
  }
  await prisma.electionResultSnapshot.update({ where: { electionId: election.id }, data: { data: data as object } });
  const before = JSON.stringify((await prisma.electionResultSnapshot.findUniqueOrThrow({ where: { electionId: election.id } })).data);
  const results = (await (await api(`${E(election)}/results`, { token: owner.token })).json()) as { analytics?: { positions: { turnoutPct?: number }[] }; positions?: { turnoutPct?: number }[] };
  const positions = results.analytics?.positions ?? results.positions!;
  assert.equal(positions[0]!.turnoutPct, 0);
  const after = JSON.stringify((await prisma.electionResultSnapshot.findUniqueOrThrow({ where: { electionId: election.id } })).data);
  assert.equal(after, before, 'the certified snapshot is not rewritten');
});
