/**
 * Lists data that breaks the one-account-per-email and one-phone-per-voter rules (D-034), and voters' phone
 * numbers that are not valid numbers (D-035: they cannot be messaged and must be corrected). Read-only.
 * Run it on a copy of migrated data (Phase 13) before `prisma migrate deploy`, which stops if any remain:
 *   npx ts-node --transpile-only scripts/find-duplicate-contacts.ts
 * Works before or after that migration. Prints masked addresses and numbers only.
 */
import { PrismaClient } from '@prisma/client';
import { FALLBACK_CALLING_CODE, parsePhone, voterPhoneKey } from '../src/lib/phoneKey';

const prisma = new PrismaClient();

function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 2)}${'*'.repeat(Math.max(1, local.length - 2))}@${domain}`;
}

function maskPhone(key: string): string {
  return key.length > 4 ? `${'*'.repeat(key.length - 4)}${key.slice(-4)}` : '****';
}

async function emailDuplicates(): Promise<number> {
  const groups = await prisma.$queryRaw<{ key: string }[]>`
    SELECT lower(email) AS key FROM users GROUP BY lower(email) HAVING COUNT(*) > 1 ORDER BY 1`;
  if (groups.length === 0) {
    console.log('Accounts: no email is used by more than one account.');
    return 0;
  }
  console.log(`Accounts: ${groups.length} email address(es) are used by more than one account (ignoring case):`);
  for (const g of groups) {
    const rows = await prisma.user.findMany({ where: { email: { equals: g.key, mode: 'insensitive' } }, select: { isActive: true, createdAt: true } });
    console.log(`- ${maskEmail(g.key)}: ${rows.map((r) => `${r.isActive ? 'active' : 'inactive'}, created ${r.createdAt.toISOString().slice(0, 10)}`).join(' | ')}`);
  }
  console.log('  Merge, rename or remove all but one of each.');
  return groups.length;
}

async function phoneDuplicates(): Promise<number> {
  const voters = await prisma.$queryRaw<{ electionId: string; title: string; membershipNumber: string; phone: string; cc: string | null }[]>`
    SELECT v."electionId", e.title, v."membershipNumber", v.phone, o."defaultCountryCode" AS cc
    FROM voters v JOIN elections e ON e.id = v."electionId" JOIN organizations o ON o.id = v."organizationId"
    WHERE v.phone IS NOT NULL AND btrim(v.phone) <> ''`;
  const groups = new Map<string, { title: string; key: string; members: string[] }>();
  const invalid: { title: string; membershipNumber: string; phone: string }[] = [];
  for (const v of voters) {
    const callingCode = v.cc || FALLBACK_CALLING_CODE;
    if (parsePhone(v.phone, callingCode).kind === 'invalid') invalid.push(v);
    const key = voterPhoneKey(v.phone, callingCode);
    if (!key) continue;
    const id = `${v.electionId}|${key}`;
    const g = groups.get(id) ?? { title: v.title, key, members: [] };
    g.members.push(v.membershipNumber);
    groups.set(id, g);
  }
  if (invalid.length > 0) {
    console.log(`Voters: ${invalid.length} phone number(s) are not valid numbers (no message can reach them; correct them, with the country code for numbers abroad):`);
    for (const v of invalid.slice(0, 200)) console.log(`- "${v.title}", ${v.membershipNumber}: ${maskPhone(v.phone.replace(/\D/g, ''))}`);
    if (invalid.length > 200) console.log(`  …and ${invalid.length - 200} more.`);
  } else {
    console.log('Voters: every phone number is a valid number.');
  }
  const shared = [...groups.values()].filter((g) => g.members.length > 1);
  if (shared.length === 0) {
    console.log('Voters: no phone number is shared by two voters in the same election.');
    return 0;
  }
  console.log(`Voters: ${shared.length} phone number(s) are shared by more than one voter in the same election:`);
  for (const g of shared) console.log(`- "${g.title}", ${maskPhone(g.key)}: ${g.members.join(', ')}`);
  console.log('  Give each voter their own number, or clear the phone on all but one.');
  return shared.length;
}

async function main() {
  const found = (await emailDuplicates()) + (await phoneDuplicates());
  if (found > 0) process.exitCode = 2;
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
