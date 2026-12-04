-- Platform settings (one row) and the placeholders for future subscription plans and billing (D-028).
-- Additive: three tables and one enum. Nothing is charged and nothing is enforced yet; every
-- organisation is on the default plan unless a subscription row says otherwise.

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED');

-- CreateTable
CREATE TABLE "platform_settings" (
    "id" TEXT NOT NULL DEFAULT 'platform',
    "registrationOpen" BOOLEAN NOT NULL DEFAULT true,
    "supportEmail" TEXT,
    "announcement" TEXT,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "platform_settings_single_row" CHECK ("id" = 'platform')
);

-- CreateTable
CREATE TABLE "plans" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "limits" JSONB NOT NULL DEFAULT '{}',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "plans_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "plans_code_key" ON "plans"("code");
-- At most one default plan.
CREATE UNIQUE INDEX "plans_one_default" ON "plans"("isDefault") WHERE "isDefault";

-- CreateTable
CREATE TABLE "organization_subscriptions" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "status" "SubscriptionStatus" NOT NULL DEFAULT 'ACTIVE',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "currentPeriodEnd" TIMESTAMP(3),
    "externalCustomerId" TEXT,
    "externalSubscriptionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_subscriptions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "organization_subscriptions_organizationId_key" ON "organization_subscriptions"("organizationId");
CREATE INDEX "organization_subscriptions_planId_idx" ON "organization_subscriptions"("planId");

-- AddForeignKey
ALTER TABLE "platform_settings" ADD CONSTRAINT "platform_settings_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "organization_subscriptions" ADD CONSTRAINT "organization_subscriptions_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "organization_subscriptions" ADD CONSTRAINT "organization_subscriptions_planId_fkey" FOREIGN KEY ("planId") REFERENCES "plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Seed: the settings row and the free default plan.
INSERT INTO "platform_settings" ("id") VALUES ('platform');
INSERT INTO "plans" ("id", "code", "name", "description", "isDefault")
VALUES ('00000000-0000-4000-8000-0000000000f1', 'free', 'Free', 'Every organisation, until billing is introduced.', true);

-- L3/L6 (docs/TENANT_SECURITY.md): invisible to Supabase Data API roles. Inside an organisation's
-- scope (platform_app) these are read-only: settings and plans are not secret, and a subscription is
-- visible only to its own organisation. Only the platform console (outside any tenant scope) writes them.
ALTER TABLE "platform_settings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "plans" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_subscriptions" ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON "platform_settings", "plans", "organization_subscriptions" FROM platform_app;
GRANT SELECT ON "platform_settings", "plans", "organization_subscriptions" TO platform_app;
CREATE POLICY tenant_select ON "platform_settings" FOR SELECT TO platform_app USING (true);
CREATE POLICY tenant_select ON "plans" FOR SELECT TO platform_app USING (true);
CREATE POLICY tenant_select ON "organization_subscriptions" FOR SELECT TO platform_app
  USING ("organizationId" = (SELECT app_current_org()));
