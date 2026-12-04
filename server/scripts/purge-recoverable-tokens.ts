/**
 * Erases the reversible copies of voting links (voting_tokens."tokenEncrypted") that the original system kept so
 * admins could re-display links. The platform never writes or reads that column (D-007); this removes the old
 * values so no database dump can ever be turned back into working links.
 *
 * IRREVERSIBLE. Links themselves keep working (verification uses the hash). Run only on the platform's own
 * database (e.g. during the IDA migration rehearsal, roadmap Phase 13), never on the original IDA system.
 *
 *   Dry run:  npx ts-node scripts/purge-recoverable-tokens.ts
 *   Erase:    npx ts-node scripts/purge-recoverable-tokens.ts --confirm-irreversible-purge
 */
import { PrismaClient } from '@prisma/client';
import 'dotenv/config';

const prisma = new PrismaClient();

async function main() {
  const remaining = await prisma.votingToken.count({ where: { tokenEncrypted: { not: null } } });
  console.log(`Voting tokens with a recoverable copy: ${remaining}`);
  if (!process.argv.includes('--confirm-irreversible-purge')) {
    console.log('Dry run only. Re-run with --confirm-irreversible-purge to erase them.');
    return;
  }
  const { count } = await prisma.votingToken.updateMany({ where: { tokenEncrypted: { not: null } }, data: { tokenEncrypted: null } });
  await prisma.auditLog.create({ data: { action: 'RECOVERABLE_TOKENS_PURGED', actorName: 'purge-recoverable-tokens script', metadata: { count } } });
  console.log(`Erased ${count} recoverable copies. Voting links still work; nobody can re-display them.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
