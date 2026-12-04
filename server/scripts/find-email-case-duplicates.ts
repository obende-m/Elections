/**
 * Lists accounts whose emails differ only by letter case (D-031). Read-only. Run it on a copy of migrated
 * data (Phase 13) to see whether any person has two accounts that sign-in has to tell apart:
 *   npx ts-node --transpile-only scripts/find-email-case-duplicates.ts
 * Prints counts and masked addresses only.
 */
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

function mask(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 2)}${'*'.repeat(Math.max(1, local.length - 2))}@${domain}`;
}

async function main() {
  const groups = await prisma.$queryRaw<{ key: string; n: bigint }[]>`
    SELECT lower(email) AS key, COUNT(*) AS n FROM users GROUP BY lower(email) HAVING COUNT(*) > 1 ORDER BY n DESC`;
  if (groups.length === 0) {
    console.log('No accounts differ only by email case.');
    return;
  }
  console.log(`${groups.length} email address(es) are shared by more than one account (ignoring case):`);
  for (const g of groups) {
    const rows = await prisma.user.findMany({ where: { email: { equals: g.key, mode: 'insensitive' } }, select: { email: true, isActive: true, createdAt: true } });
    console.log(`- ${mask(g.key)}: ${rows.map((r) => `${r.isActive ? 'active' : 'inactive'}, created ${r.createdAt.toISOString().slice(0, 10)}`).join(' | ')}`);
  }
  console.log('Sign-in picks the exact spelling, else the one account whose password matches. Merge or deactivate duplicates to be sure.');
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
