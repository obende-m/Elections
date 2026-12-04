-- Phase 7: secure voter-link distribution (docs/DECISIONS.md D-007, D-008, D-009). Additive only.
-- voting_tokens.tokenEncrypted becomes optional: the platform stops writing it (credentials are hash-only).
-- Existing values are NOT cleared here; scripts/purge-recoverable-tokens.ts does that, on explicit request.

-- CreateEnum
CREATE TYPE "DistributionKind" AS ENUM ('INVITE', 'REMINDER');

-- CreateEnum
CREATE TYPE "DistributionAudience" AS ENUM ('NOT_SENT', 'NOT_VOTED', 'SELECTED');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RecipientStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "message_logs" ADD COLUMN     "provider" TEXT,
ADD COLUMN     "recipientId" TEXT;

-- AlterTable
ALTER TABLE "voting_tokens" ALTER COLUMN "tokenEncrypted" DROP NOT NULL;

-- CreateTable
CREATE TABLE "distribution_campaigns" (
    "id" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "kind" "DistributionKind" NOT NULL,
    "audience" "DistributionAudience" NOT NULL,
    "channels" TEXT[],
    "status" "CampaignStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "distribution_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "distribution_recipients" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "voterId" TEXT NOT NULL,
    "status" "RecipientStatus" NOT NULL DEFAULT 'QUEUED',
    "reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "tokenId" TEXT,

    CONSTRAINT "distribution_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "distribution_campaigns_electionId_createdAt_idx" ON "distribution_campaigns"("electionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "distribution_campaigns_id_electionId_key" ON "distribution_campaigns"("id", "electionId");

-- CreateIndex
CREATE INDEX "distribution_recipients_status_claimedAt_idx" ON "distribution_recipients"("status", "claimedAt");

-- CreateIndex
CREATE INDEX "distribution_recipients_electionId_idx" ON "distribution_recipients"("electionId");

-- CreateIndex
CREATE UNIQUE INDEX "distribution_recipients_campaignId_voterId_key" ON "distribution_recipients"("campaignId", "voterId");

-- CreateIndex
CREATE INDEX "message_logs_recipientId_idx" ON "message_logs"("recipientId");

-- AddForeignKey
ALTER TABLE "message_logs" ADD CONSTRAINT "message_logs_recipientId_fkey" FOREIGN KEY ("recipientId") REFERENCES "distribution_recipients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_campaigns" ADD CONSTRAINT "distribution_campaigns_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_recipients" ADD CONSTRAINT "distribution_recipients_campaignId_electionId_fkey" FOREIGN KEY ("campaignId", "electionId") REFERENCES "distribution_campaigns"("id", "electionId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_recipients" ADD CONSTRAINT "distribution_recipients_voterId_electionId_fkey" FOREIGN KEY ("voterId", "electionId") REFERENCES "voters"("id", "electionId") ON DELETE CASCADE ON UPDATE CASCADE;


-- Every table has RLS (tests/tenancy-foundation.test.ts).
ALTER TABLE "distribution_campaigns" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "distribution_recipients" ENABLE ROW LEVEL SECURITY;
