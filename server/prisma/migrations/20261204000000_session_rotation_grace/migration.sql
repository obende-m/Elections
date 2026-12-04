-- Refresh-token rotation grace (D-030): a rotated session is kept for a short window instead of being
-- deleted at once, so a request already carrying the previous token (a reload during refresh, two tabs)
-- is not signed out. Additive: one nullable column.
ALTER TABLE "sessions" ADD COLUMN "rotatedAt" TIMESTAMP(3);
CREATE INDEX "sessions_userId_idx" ON "sessions"("userId");
