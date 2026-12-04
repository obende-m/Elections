-- Per-organisation email sending for voting links (own Resend account or the platform's), and a
-- per-recipient 'not before' time so sends wait for an email account's daily limit to reset.
-- Additive: one enum, one table, one nullable column. Credentials are stored encrypted (lib/secretBox.ts).

-- CreateEnum
CREATE TYPE "EmailSendingMode" AS ENUM ('PLATFORM', 'OWN_RESEND');

-- AlterTable
ALTER TABLE "distribution_recipients" ADD COLUMN     "notBefore" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "organization_email_settings" (
    "organizationId" TEXT NOT NULL,
    "mode" "EmailSendingMode" NOT NULL DEFAULT 'PLATFORM',
    "senderName" TEXT,
    "replyTo" TEXT,
    "fromAddress" TEXT,
    "apiKeyCiphertext" TEXT,
    "apiKeyHint" TEXT,
    "dailyLimit" INTEGER,
    "webhookSecretCiphertext" TEXT,
    "lastTestAt" TIMESTAMP(3),
    "lastTestOk" BOOLEAN,
    "lastTestError" TEXT,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_email_settings_pkey" PRIMARY KEY ("organizationId")
);

-- AddForeignKey
ALTER TABLE "organization_email_settings" ADD CONSTRAINT "organization_email_settings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- L3/L6 (docs/TENANT_SECURITY.md): invisible to Supabase Data API roles; platform_app limited to its organisation.
ALTER TABLE "organization_email_settings" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON "organization_email_settings" TO platform_app;
CREATE POLICY tenant_isolation ON "organization_email_settings" FOR ALL TO platform_app
  USING ("organizationId" = (SELECT app_current_org()))
  WITH CHECK ("organizationId" = (SELECT app_current_org()));

-- The worker looks for due recipients.
CREATE INDEX "distribution_recipients_status_notBefore_idx" ON "distribution_recipients"("status", "notBefore");
