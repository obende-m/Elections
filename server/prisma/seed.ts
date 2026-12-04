import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/lib/password';

const prisma = new PrismaClient();

/**
 * Bootstraps the platform's FIRST PLATFORM_SUPER_ADMIN from SEED_ADMIN_* — and only the first. It runs
 * on every deploy, so it must be idempotent and must never escalate anyone later:
 *  - a platform super admin already exists -> change nothing, whatever SEED_ADMIN_EMAIL now says
 *    (editing an env var must not mint a new super admin; further staff are granted in-app);
 *  - none exists and no account has that email -> create it as PLATFORM_SUPER_ADMIN;
 *  - none exists and the account exists (e.g. a freshly migrated copy of the original system) -> grant it.
 * The password of an existing account is never touched. A platform super admin manages organisations;
 * it has no access to any organisation's elections unless it is also made a member of it (D-006).
 */
async function main() {
  // Stored in lowercase, like every account the application creates (D-031).
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase();
  const fullName = process.env.SEED_ADMIN_NAME;
  const password = process.env.SEED_ADMIN_PASSWORD;

  if (!email || !fullName || !password) {
    throw new Error('SEED_ADMIN_EMAIL, SEED_ADMIN_NAME, and SEED_ADMIN_PASSWORD must be set to seed the bootstrap admin.');
  }

  const superAdmins = await prisma.user.count({ where: { platformRole: 'PLATFORM_SUPER_ADMIN' } });
  if (superAdmins > 0) {
    console.log('Platform super admin already bootstrapped; nothing to do.');
    return;
  }

  const existing = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
  if (existing) {
    await prisma.user.update({ where: { id: existing.id }, data: { platformRole: 'PLATFORM_SUPER_ADMIN' } });
    console.log(`No platform super admin existed; granted to ${existing.email}`);
    return;
  }

  const admin = await prisma.user.create({
    data: { email, fullName, passwordHash: await hashPassword(password), platformRole: 'PLATFORM_SUPER_ADMIN' },
  });
  console.log(`Bootstrap platform super admin created: ${admin.email}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
