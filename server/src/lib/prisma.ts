import { Prisma, PrismaClient } from '@prisma/client';
import { currentTenant, runInTenantTransaction } from './tenantContext';

/**
 * One database client for the whole app.
 *
 * Tenant scoping (layer L6, D-024): inside runAsTenant (organisation routes), every query runs in a
 * transaction that first switches to the non-owner role `platform_app` and sets `app.org_id`. The RLS
 * policies (migration 20261128000000_tenant_rls_policies) then restrict it to that organisation.
 * - A single query becomes [scope, query] in one batch transaction.
 * - An interactive transaction scopes itself at its start; its queries are not wrapped again.
 * - A batch transaction gets the scope statement prepended.
 * Outside runAsTenant nothing changes: the app's own connection is used as before.
 */
const base = new PrismaClient();

/** set_config(..., true) is transaction-local: it ends with the transaction and never leaks to the pooled connection. */
function scopeStatement(client: { $executeRaw: PrismaClient['$executeRaw'] }, organizationId: string) {
  return client.$executeRaw`SELECT set_config('role', 'platform_app', true), set_config('app.org_id', ${organizationId}, true)`;
}

const extended = base.$extends({
  name: 'tenant-scope',
  query: {
    async $allOperations({ args, query }) {
      const tenant = currentTenant();
      if (!tenant || tenant.inTransaction) return query(args);
      const [, result] = await base.$transaction([scopeStatement(base, tenant.organizationId), query(args) as Prisma.PrismaPromise<unknown>]);
      return result;
    },
  },
});

type ExtendedClient = typeof extended;
type TxCallback<R> = (tx: Omit<ExtendedClient, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>) => Promise<R>;
type TxOptions = { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel };

const originalTransaction = extended.$transaction.bind(extended) as (...a: unknown[]) => Promise<unknown>;

function scopedTransaction(arg: unknown, options?: TxOptions): Promise<unknown> {
  const tenant = currentTenant();
  if (!tenant || tenant.inTransaction) return originalTransaction(arg, options);
  if (typeof arg === 'function') {
    return originalTransaction(
      (tx: ExtendedClient) =>
        runInTenantTransaction(tenant, async () => {
          await scopeStatement(tx, tenant.organizationId);
          return (arg as TxCallback<unknown>)(tx);
        }),
      options
    );
  }
  // Batch form. The elements are lazy; they execute inside this call, so they see inTransaction.
  return runInTenantTransaction(tenant, async () => {
    const results = (await originalTransaction([scopeStatement(extended, tenant.organizationId), ...(arg as unknown[])], options)) as unknown[];
    return results.slice(1);
  });
}

Object.defineProperty(extended, '$transaction', { value: scopedTransaction, writable: false, configurable: false });

// Reuse a single client across ts-node-dev hot reloads to avoid exhausting DB connections.
const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// A query-only extension leaves the model API unchanged, so the plain client type describes it
// exactly (and keeps Prisma.TransactionClient compatible across the services).
export const prisma: PrismaClient = globalForPrisma.prisma ?? (extended as unknown as PrismaClient);

if (process.env.NODE_ENV !== 'production') {
  globalForPrisma.prisma = prisma;
}
