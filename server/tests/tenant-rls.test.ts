/**
 * Tenant isolation layer L6: Postgres row-level security under the platform_app role.
 * Proves that inside an organisation's scope a query that forgets its WHERE clause still returns only
 * that organisation's rows (single queries, raw SQL, interactive and batch transactions), that writes
 * into another organisation are refused, that an unset scope sees nothing, and that the scope never
 * leaks to the pooled connection or to code outside it. Synthetic data only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import { prisma, makeOrg, makeElection, makeVoter, makeUser, addMember } from './helpers';
import { currentTenant, runAsTenant, runOutsideTenant } from '../src/lib/tenantContext';
import { uploadImage } from '../src/middleware/upload';

let A: { id: string };
let B: { id: string };
let electionA: { id: string; organizationId: string };
let electionB: { id: string; organizationId: string };

before(async () => {
  A = await makeOrg({ name: 'RLS Org A' });
  B = await makeOrg({ name: 'RLS Org B' });
  ({ election: electionA } = await makeElection(A.id));
  ({ election: electionB } = await makeElection(B.id));
  await makeVoter(electionA, 'Voter A1');
  await makeVoter(electionA, 'Voter A2');
  await makeVoter(electionB, 'Voter B1');
});

after(async () => {
  await prisma.$disconnect();
});

test('the platform_app role cannot bypass RLS, and every table has a policy for it', async () => {
  const [role] = await prisma.$queryRaw<{ rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }[]>`
    SELECT rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'platform_app'`;
  assert.deepEqual(role, { rolsuper: false, rolbypassrls: false, rolcanlogin: false });

  const missing = await prisma.$queryRaw<{ tablename: string }[]>`
    SELECT t.tablename FROM pg_tables t
    WHERE t.schemaname = 'public' AND t.tablename <> '_prisma_migrations'
      AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = t.tablename AND 'platform_app' = ANY (p.roles))`;
  assert.deepEqual(missing, [], 'a new table needs a tenant policy (see migration 20261128000000_tenant_rls_policies)');

  const [{ migrations }] = await prisma.$queryRaw<{ migrations: boolean }[]>`SELECT has_table_privilege('platform_app', '_prisma_migrations', 'SELECT') AS migrations`;
  assert.equal(migrations, false);
});

test('a query with no WHERE clause returns only the current organisation’s rows', async () => {
  const outside = await prisma.voter.findMany({ where: { organizationId: { in: [A.id, B.id] } } });
  assert.equal(outside.length, 3, 'outside any scope the app still sees every organisation (sign-in, voting, console)');

  await runAsTenant(A.id, async () => {
    const voters = await prisma.voter.findMany();
    assert.ok(voters.length >= 2 && voters.every((v) => v.organizationId === A.id), 'only A’s voters');
    assert.deepEqual((await prisma.organization.findMany()).map((o) => o.id), [A.id], 'only A itself');
    assert.equal(await prisma.election.count({ where: { id: electionB.id } }), 0, 'B’s election is invisible even by id');
    assert.equal(await prisma.candidateTally.count({ where: { electionId: electionB.id } }), 0, 'tables without an organisation column are scoped through their election');
    assert.ok((await prisma.candidateTally.count({ where: { electionId: electionA.id } })) > 0);

    const [raw] = await prisma.$queryRaw<{ n: number; who: string }[]>`SELECT count(*)::int AS n, current_user AS who FROM voters WHERE "organizationId" = ${B.id}`;
    assert.deepEqual(raw, { n: 0, who: 'platform_app' }, 'raw SQL is scoped too');
  });
});

test('interactive and batch transactions are scoped, and keep their own semantics', async () => {
  await runAsTenant(A.id, async () => {
    const seen = await prisma.$transaction(async (tx) => {
      const [{ who }] = await tx.$queryRaw<{ who: string }[]>`SELECT current_user AS who`;
      assert.equal(who, 'platform_app');
      return tx.voter.findMany({ select: { organizationId: true } });
    });
    assert.ok(seen.length >= 2 && seen.every((v) => v.organizationId === A.id));

    const [count, rows] = await prisma.$transaction([prisma.voter.count(), prisma.voter.findMany({ where: { electionId: electionB.id } })]);
    assert.ok(count >= 2);
    assert.deepEqual(rows, [], 'batch results line up with their queries');

    await assert.rejects(
      prisma.$transaction(async (tx) => {
        await tx.voter.update({ where: { id: (await tx.voter.findFirstOrThrow()).id }, data: { fullName: 'Rolled back' } });
        throw new Error('abort');
      }),
      /abort/
    );
    assert.equal(await prisma.voter.count({ where: { fullName: 'Rolled back' } }), 0, 'a failed transaction still rolls back');
  });
});

test('writes cannot reach another organisation', async () => {
  await runAsTenant(A.id, async () => {
    const touched = await prisma.voter.updateMany({ data: { email: 'scoped@example.test' } });
    assert.ok(touched.count >= 2);
    await assert.rejects(
      prisma.voter.create({ data: { electionId: electionB.id, organizationId: B.id, membershipNumber: 'X-RLS', fullName: 'Intruder' } }),
      /row-level security|violates/i,
      'inserting a row for B is refused'
    );
    assert.equal((await prisma.voter.deleteMany({ where: { electionId: electionB.id } })).count, 0);
    assert.equal((await prisma.organization.updateMany({ where: { id: B.id }, data: { name: 'Hijacked' } })).count, 0);
  });
  assert.equal(await prisma.voter.count({ where: { organizationId: B.id, email: 'scoped@example.test' } }), 0, 'B’s voters untouched');
  assert.equal(await prisma.voter.count({ where: { organizationId: B.id } }), 1);
  assert.notEqual((await prisma.organization.findUniqueOrThrow({ where: { id: B.id } })).name, 'Hijacked');
});

test('an account shared with another organisation cannot be changed from this one (DB-enforced)', async () => {
  const shared = await makeUser();
  await addMember(A.id, shared.id, 'ELECTION_OFFICER');
  await addMember(B.id, shared.id, 'ORG_ADMIN');
  const own = await makeUser();
  await addMember(A.id, own.id, 'AUDITOR');
  await runAsTenant(A.id, async () => {
    await assert.rejects(prisma.user.update({ where: { id: shared.id }, data: { fullName: 'Taken over' } }), 'refused even without the app-level check');
    assert.equal((await prisma.session.deleteMany({ where: { userId: shared.id } })).count, 0);
    await prisma.user.update({ where: { id: own.id }, data: { fullName: 'Managed here' } });
  });
  assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: own.id } })).fullName, 'Managed here');
  assert.notEqual((await prisma.user.findUniqueOrThrow({ where: { id: shared.id } })).fullName, 'Taken over');
});

test('fails closed: the role without an organisation sees nothing', async () => {
  const counts = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('role', 'platform_app', true)`;
    return tx.$queryRaw<{ voters: number; elections: number; orgs: number }[]>`
      SELECT (SELECT count(*)::int FROM voters) AS voters, (SELECT count(*)::int FROM elections) AS elections, (SELECT count(*)::int FROM organizations) AS orgs`;
  });
  assert.deepEqual(counts, [{ voters: 0, elections: 0, orgs: 0 }]);
});

test('the scope never leaks to the pooled connection or outside its callback', async () => {
  await runAsTenant(A.id, () => Promise.all(Array.from({ length: 8 }, () => prisma.voter.count())));
  const rows = await Promise.all(
    Array.from({ length: 8 }, () => prisma.$queryRaw<{ who: string; org: string | null }[]>`SELECT current_user AS who, nullif(current_setting('app.org_id', true), '') AS org`)
  );
  for (const [r] of rows) {
    assert.notEqual(r.who, 'platform_app');
    assert.equal(r.org, null);
  }
  await runAsTenant(A.id, async () => {
    assert.equal(currentTenant()?.organizationId, A.id);
    await runOutsideTenant(async () => {
      assert.equal(currentTenant(), undefined);
      assert.equal(await prisma.voter.count({ where: { organizationId: B.id } }), 1, 'explicitly cross-organisation code still works');
    });
  });
});

test('the scope survives the middleware that runs after it (body parsing, file uploads)', async () => {
  const app = express();
  app.use(express.json());
  app.use((_req, _res, next) => runAsTenant(A.id, () => next()));
  app.post('/upload', uploadImage.single('logo'), async (_req, res) => {
    res.json({ tenant: currentTenant()?.organizationId ?? null, orgs: (await prisma.organization.findMany({ select: { id: true } })).map((o) => o.id) });
  });
  app.post('/json', async (_req, res) => {
    res.json({ tenant: currentTenant()?.organizationId ?? null });
  });
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const form = new FormData();
    form.append('logo', new Blob([Buffer.from('iVBORw0KGgo=', 'base64')], { type: 'image/png' }), 'logo.png');
    const up = (await (await fetch(`${base}/upload`, { method: 'POST', body: form })).json()) as { tenant: string; orgs: string[] };
    assert.deepEqual(up, { tenant: A.id, orgs: [A.id] }, 'after multer');
    const js = (await (await fetch(`${base}/json`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"a":1}' })).json()) as { tenant: string };
    assert.equal(js.tenant, A.id);
  } finally {
    server.close();
  }
});
