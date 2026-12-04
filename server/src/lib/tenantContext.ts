import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Tenant isolation layer L6 (docs/TENANT_SECURITY.md, D-024). While code runs inside runAsTenant, every
 * database query goes through the non-owner role `platform_app` with `app.org_id` set to this
 * organisation, and Postgres row-level security limits it to that organisation's rows (src/lib/prisma.ts).
 *
 * Only resolveOrganization enters it, after it has verified the caller's active membership. Code that
 * must work across organisations (sign-in, voting links, the platform console, background workers)
 * runs outside it.
 */
interface TenantStore {
  organizationId: string;
  /** True inside a transaction that already switched role (its queries must not be wrapped again). */
  inTransaction: boolean;
}

const storage = new AsyncLocalStorage<TenantStore>();

export function runAsTenant<T>(organizationId: string, fn: () => T): T {
  if (!organizationId) throw new Error('runAsTenant needs an organisation id');
  return storage.run({ organizationId, inTransaction: false }, fn);
}

/**
 * Leaves any tenant scope (for work that is deliberately cross-organisation, such as a queue worker).
 * Prisma queries are lazy (they run when awaited), so await them INSIDE the callback:
 *   runOutsideTenant(async () => await prisma.x.count())   // runs unscoped
 *   runOutsideTenant(() => prisma.x.count())               // would run scoped, when the caller awaits
 */
export function runOutsideTenant<T>(fn: () => T): T {
  return storage.exit(fn);
}

export function currentTenant(): Readonly<TenantStore> | undefined {
  return storage.getStore();
}

/** @internal used by src/lib/prisma.ts */
export function runInTenantTransaction<T>(store: TenantStore, fn: () => T): T {
  return storage.run({ ...store, inTransaction: true }, fn);
}
