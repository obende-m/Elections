/**
 * Phase 2.1 — data-layer tenancy guarantees, tested directly against the database (synthetic data only).
 * These hold no matter what the application code does: they are what makes a cross-tenant bug fail loudly
 * instead of silently storing a voter, token or vote under the wrong organisation.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const dbName = (process.env.DATABASE_URL ?? '').split('?')[0].split('/').pop() ?? '';
if (!dbName.endsWith('_test')) throw new Error(`Refusing to run against database "${dbName}" - its name must end in "_test".`);

import { prisma } from '../src/lib/prisma';

const stamp = Date.now();
let orgA: { id: string };
let orgB: { id: string };

async function makeOrg(label: string) {
  return prisma.organization.create({ data: { slug: `t-${label}-${stamp}`, name: `Test Org ${label}`, status: 'ACTIVE' } });
}

async function makeElection(organizationId: string) {
  const election = await prisma.election.create({ data: { organizationId, title: 'Tenancy', year: 2026, status: 'DRAFT' } });
  const [p1, p2] = await Promise.all(
    ['Chair', 'Secretary'].map((title) => prisma.position.create({ data: { electionId: election.id, organizationId, title } }))
  );
  const c1 = await prisma.candidate.create({ data: { electionId: election.id, organizationId, positionId: p1.id, name: 'One' } });
  const c2 = await prisma.candidate.create({ data: { electionId: election.id, organizationId, positionId: p2.id, name: 'Two' } });
  const voter = await prisma.voter.create({ data: { electionId: election.id, organizationId, membershipNumber: `T-${election.id.slice(0, 8)}`, fullName: 'Tenant Voter' } });
  return { election, p1, p2, c1, c2, voter };
}

const FK_VIOLATION = /Foreign key constraint (failed|violated)|violates foreign key constraint|violates RESTRICT setting of foreign key constraint|P2003/;

before(async () => {
  orgA = await makeOrg('a');
  orgB = await makeOrg('b');
});

after(async () => {
  await prisma.$disconnect();
});

test('every table in the schema has Row Level Security enabled (blocks the Supabase Data API)', async () => {
  const rows = await prisma.$queryRaw<{ tablename: string; rls: boolean }[]>`
    SELECT c.relname AS tablename, c.relrowsecurity AS rls
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema() AND c.relkind = 'r'`;
  assert.ok(rows.length >= 16, 'expected the platform tables to exist');
  const missing = rows.filter((r) => !r.rls).map((r) => r.tablename);
  assert.deepEqual(missing, [], `tables without RLS: ${missing.join(', ')} — enable it in the migration that creates them`);
});

test('a non-owner role (like Supabase anon/authenticated) sees no rows even with SELECT granted', async () => {
  const { election } = await makeElection(orgA.id);
  await prisma.$executeRawUnsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rls_probe') THEN CREATE ROLE rls_probe NOLOGIN; END IF; END $$`);
  // A hosted database's owner is not a superuser, so it must be granted the role before switching to it.
  await prisma.$executeRawUnsafe('GRANT rls_probe TO CURRENT_USER');
  await prisma.$executeRawUnsafe('GRANT USAGE ON SCHEMA public TO rls_probe');
  await prisma.$executeRawUnsafe('GRANT SELECT ON ALL TABLES IN SCHEMA public TO rls_probe');

  const visible = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE rls_probe');
    const tables = ['organizations', 'elections', 'voters', 'voting_tokens', 'votes', 'audit_logs', 'users', 'sessions'];
    const counts: Record<string, number> = {};
    for (const t of tables) {
      const [{ n }] = await tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM "${t}"`);
      counts[t] = n;
    }
    return counts;
  });
  assert.ok((await prisma.election.count({ where: { id: election.id } })) === 1, 'the owner (the app) still sees the data');
  for (const [table, n] of Object.entries(visible)) assert.equal(n, 0, `${table} leaked ${n} rows to a non-owner role`);
});

test('database refuses a voter whose organisation differs from its election’s', async () => {
  const { election } = await makeElection(orgA.id);
  await assert.rejects(
    prisma.voter.create({ data: { electionId: election.id, organizationId: orgB.id, membershipNumber: `X-${stamp}`, fullName: 'Cross Tenant' } }),
    FK_VIOLATION
  );
});

test('database refuses positions, candidates, tokens and message logs attributed to another organisation', async () => {
  const { election, p1, voter } = await makeElection(orgA.id);
  await assert.rejects(prisma.position.create({ data: { electionId: election.id, organizationId: orgB.id, title: 'Rogue' } }), FK_VIOLATION);
  await assert.rejects(
    prisma.candidate.create({ data: { electionId: election.id, organizationId: orgB.id, positionId: p1.id, name: 'Rogue' } }),
    FK_VIOLATION
  );
  await assert.rejects(
    prisma.votingToken.create({ data: { electionId: election.id, organizationId: orgB.id, voterId: voter.id, tokenHash: `rogue-${stamp}`, tokenEncrypted: 'x' } }),
    FK_VIOLATION
  );
  await assert.rejects(
    prisma.messageLog.create({ data: { electionId: election.id, organizationId: orgB.id, voterId: voter.id, channel: 'SMS', toNumber: '+0', status: 'x' } }),
    FK_VIOLATION
  );
});

test('database refuses a token or vote pointing at a voter on another election’s roll', async () => {
  const a = await makeElection(orgA.id);
  const other = await makeElection(orgA.id); // same organisation, different election
  await assert.rejects(
    prisma.votingToken.create({ data: { electionId: a.election.id, organizationId: orgA.id, voterId: other.voter.id, tokenHash: `xe-${stamp}`, tokenEncrypted: 'x' } }),
    FK_VIOLATION
  );
  await assert.rejects(
    prisma.vote.create({
      data: { electionId: a.election.id, organizationId: orgA.id, positionId: a.p1.id, candidateId: a.c1.id, voterId: other.voter.id, referenceNumber: 'T-XE' },
    }),
    FK_VIOLATION
  );
});

test('database refuses a vote for a candidate who stands for a different position', async () => {
  const { election, p1, c2, voter } = await makeElection(orgA.id);
  await assert.rejects(
    prisma.vote.create({ data: { electionId: election.id, organizationId: orgA.id, positionId: p1.id, candidateId: c2.id, voterId: voter.id, referenceNumber: 'T-POS' } }),
    FK_VIOLATION
  );
});

test('database refuses a vote whose position belongs to another election', async () => {
  const a = await makeElection(orgA.id);
  const b = await makeElection(orgA.id);
  await assert.rejects(
    prisma.vote.create({ data: { electionId: a.election.id, organizationId: orgA.id, positionId: b.p1.id, candidateId: b.c1.id, voterId: a.voter.id, referenceNumber: 'T-EL' } }),
    FK_VIOLATION
  );
});

test('a consistent vote is accepted', async () => {
  const { election, p1, c1, voter } = await makeElection(orgA.id);
  const vote = await prisma.vote.create({ data: { electionId: election.id, organizationId: orgA.id, positionId: p1.id, candidateId: c1.id, voterId: voter.id, referenceNumber: 'T-OK' } });
  assert.equal(vote.organizationId, orgA.id);
});

test('audit rows for an election always carry that election’s organisation, whatever the caller passes', async () => {
  const { election } = await makeElection(orgA.id);
  const spoofed = await prisma.auditLog.create({ data: { action: 'TEST_TENANT_AUDIT', electionId: election.id, organizationId: orgB.id } });
  assert.equal(spoofed.organizationId, orgA.id, 'trigger overrides a wrong organisation');
  const implicit = await prisma.auditLog.create({ data: { action: 'TEST_TENANT_AUDIT', electionId: election.id } });
  assert.equal(implicit.organizationId, orgA.id, 'trigger fills a missing organisation');
  const platform = await prisma.auditLog.create({ data: { action: 'TEST_PLATFORM_AUDIT' } });
  assert.equal(platform.organizationId, null, 'platform-level events without an election stay unattributed');
  const moved = await prisma.auditLog.update({ where: { id: platform.id }, data: { organizationId: orgB.id, electionId: election.id } });
  assert.equal(moved.organizationId, orgA.id, 'the trigger also applies on update');
});

test('an organisation that owns elections cannot be deleted (history is never cascaded away)', async () => {
  const org = await makeOrg('nodelete');
  await makeElection(org.id);
  await assert.rejects(prisma.organization.delete({ where: { id: org.id } }), FK_VIOLATION);
});
