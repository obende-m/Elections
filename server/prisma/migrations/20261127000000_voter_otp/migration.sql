-- Phase 8: optional phone verification (docs/DECISIONS.md D-010). Additive only.

-- CreateTable
CREATE TABLE "otp_challenges" (
    "id" TEXT NOT NULL,
    "tokenId" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "codeHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sendCount" INTEGER NOT NULL DEFAULT 0,
    "windowStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSentAt" TIMESTAMP(3),
    "verifiedAt" TIMESTAMP(3),

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "otp_challenges_tokenId_key" ON "otp_challenges"("tokenId");

-- CreateIndex
CREATE INDEX "otp_challenges_electionId_idx" ON "otp_challenges"("electionId");

-- AddForeignKey
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_tokenId_fkey" FOREIGN KEY ("tokenId") REFERENCES "voting_tokens"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "otp_challenges" ENABLE ROW LEVEL SECURITY;
