-- Phase 2.1: organisation tenancy at the data layer.
--
-- Additive and data-preserving. On a database that already holds elections (e.g. a restored copy of
-- the original single-organisation system) it creates exactly one generic "Legacy Organization" and
-- attaches every existing row to it; on an empty database it creates nothing. No row is deleted.
-- See docs/DECISIONS.md D-002, D-003, D-004a, D-012.

-- ---------------------------------------------------------------------------
-- 1. Organisations
-- ---------------------------------------------------------------------------
CREATE TYPE "OrganizationStatus" AS ENUM ('PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED', 'REJECTED', 'ARCHIVED');

CREATE TYPE "OrganizationType" AS ENUM ('COMMUNITY_ASSOCIATION', 'PROFESSIONAL_ASSOCIATION', 'ALUMNI_ASSOCIATION', 'STUDENT_ASSOCIATION', 'SCHOOL', 'RELIGIOUS_ORGANIZATION', 'UNION', 'COOPERATIVE', 'CLUB', 'OTHER');

CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "OrganizationType" NOT NULL DEFAULT 'OTHER',
    "status" "OrganizationStatus" NOT NULL DEFAULT 'PENDING_APPROVAL',
    "description" TEXT,
    "logoUrl" TEXT,
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "website" TEXT,
    "address" TEXT,
    "registrationNumber" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "defaultCountryCode" TEXT,
    "settings" JSONB,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "suspendedAt" TIMESTAMP(3),
    "suspensionReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "organizations_slug_key" ON "organizations"("slug");
CREATE INDEX "organizations_status_idx" ON "organizations"("status");

-- The legacy organisation, only when there is legacy data to own. Fixed id so the application's
-- transitional shim (src/lib/organization.ts) and the claim script find the same row. Timezone and
-- calling code are the values the original system hardcoded, so migrated behaviour is unchanged.
INSERT INTO "organizations" ("id", "slug", "name", "type", "status", "timezone", "defaultCountryCode", "approvedAt", "updatedAt")
SELECT '00000000-0000-4000-8000-000000000001', 'legacy-organization', 'Legacy Organization', 'OTHER', 'ACTIVE', 'Africa/Lagos', '234', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE EXISTS (SELECT 1 FROM "elections");

-- ---------------------------------------------------------------------------
-- 2. Add organizationId (nullable first), backfill, then enforce
-- ---------------------------------------------------------------------------
ALTER TABLE "elections"     ADD COLUMN "organizationId" TEXT;
ALTER TABLE "positions"     ADD COLUMN "organizationId" TEXT;
ALTER TABLE "candidates"    ADD COLUMN "organizationId" TEXT;
ALTER TABLE "voters"        ADD COLUMN "organizationId" TEXT;
ALTER TABLE "voting_tokens" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "votes"         ADD COLUMN "organizationId" TEXT;
ALTER TABLE "message_logs"  ADD COLUMN "organizationId" TEXT;
ALTER TABLE "audit_logs"    ADD COLUMN "organizationId" TEXT;

UPDATE "elections" SET "organizationId" = '00000000-0000-4000-8000-000000000001';

UPDATE "positions"     t SET "organizationId" = e."organizationId" FROM "elections" e WHERE e."id" = t."electionId";
UPDATE "candidates"    t SET "organizationId" = e."organizationId" FROM "elections" e WHERE e."id" = t."electionId";
UPDATE "voters"        t SET "organizationId" = e."organizationId" FROM "elections" e WHERE e."id" = t."electionId";
UPDATE "voting_tokens" t SET "organizationId" = e."organizationId" FROM "elections" e WHERE e."id" = t."electionId";
UPDATE "votes"         t SET "organizationId" = e."organizationId" FROM "elections" e WHERE e."id" = t."electionId";
UPDATE "message_logs"  t SET "organizationId" = e."organizationId" FROM "elections" e WHERE e."id" = t."electionId";
UPDATE "audit_logs"    t SET "organizationId" = e."organizationId" FROM "elections" e WHERE e."id" = t."electionId";
-- In the original single-organisation system every admin-level event (logins, account management)
-- belonged to that one organisation, so legacy rows without an election go to it as well.
UPDATE "audit_logs" SET "organizationId" = '00000000-0000-4000-8000-000000000001'
WHERE "organizationId" IS NULL AND EXISTS (SELECT 1 FROM "organizations" WHERE "id" = '00000000-0000-4000-8000-000000000001');

ALTER TABLE "elections"     ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "positions"     ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "candidates"    ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "voters"        ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "voting_tokens" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "votes"         ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "message_logs"  ALTER COLUMN "organizationId" SET NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. Replace single-column foreign keys with tenant-consistent composite ones (D-003)
-- ---------------------------------------------------------------------------
ALTER TABLE "candidates"    DROP CONSTRAINT "candidates_positionId_fkey";
ALTER TABLE "message_logs"  DROP CONSTRAINT "message_logs_electionId_fkey";
ALTER TABLE "message_logs"  DROP CONSTRAINT "message_logs_voterId_fkey";
ALTER TABLE "positions"     DROP CONSTRAINT "positions_electionId_fkey";
ALTER TABLE "voters"        DROP CONSTRAINT "voters_electionId_fkey";
ALTER TABLE "votes"         DROP CONSTRAINT "votes_candidateId_fkey";
ALTER TABLE "votes"         DROP CONSTRAINT "votes_electionId_fkey";
ALTER TABLE "votes"         DROP CONSTRAINT "votes_positionId_fkey";
ALTER TABLE "votes"         DROP CONSTRAINT "votes_voterId_fkey";
ALTER TABLE "voting_tokens" DROP CONSTRAINT "voting_tokens_electionId_fkey";
ALTER TABLE "voting_tokens" DROP CONSTRAINT "voting_tokens_voterId_fkey";

CREATE INDEX "audit_logs_organizationId_timestamp_idx" ON "audit_logs"("organizationId", "timestamp");
CREATE INDEX "candidates_electionId_idx" ON "candidates"("electionId");
CREATE UNIQUE INDEX "candidates_id_positionId_key" ON "candidates"("id", "positionId");
CREATE INDEX "elections_organizationId_status_idx" ON "elections"("organizationId", "status");
CREATE UNIQUE INDEX "elections_id_organizationId_key" ON "elections"("id", "organizationId");
CREATE INDEX "message_logs_organizationId_idx" ON "message_logs"("organizationId");
CREATE INDEX "positions_organizationId_idx" ON "positions"("organizationId");
CREATE UNIQUE INDEX "positions_id_electionId_key" ON "positions"("id", "electionId");
CREATE INDEX "voters_organizationId_idx" ON "voters"("organizationId");
CREATE UNIQUE INDEX "voters_id_electionId_key" ON "voters"("id", "electionId");
CREATE INDEX "votes_organizationId_idx" ON "votes"("organizationId");
CREATE INDEX "voting_tokens_organizationId_idx" ON "voting_tokens"("organizationId");

ALTER TABLE "elections" ADD CONSTRAINT "elections_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "positions" ADD CONSTRAINT "positions_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_positionId_electionId_fkey" FOREIGN KEY ("positionId", "electionId") REFERENCES "positions"("id", "electionId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "candidates" ADD CONSTRAINT "candidates_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "voters" ADD CONSTRAINT "voters_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "voting_tokens" ADD CONSTRAINT "voting_tokens_voterId_electionId_fkey" FOREIGN KEY ("voterId", "electionId") REFERENCES "voters"("id", "electionId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "voting_tokens" ADD CONSTRAINT "voting_tokens_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_logs" ADD CONSTRAINT "message_logs_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "message_logs" ADD CONSTRAINT "message_logs_voterId_electionId_fkey" FOREIGN KEY ("voterId", "electionId") REFERENCES "voters"("id", "electionId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "votes" ADD CONSTRAINT "votes_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "votes" ADD CONSTRAINT "votes_positionId_electionId_fkey" FOREIGN KEY ("positionId", "electionId") REFERENCES "positions"("id", "electionId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "votes" ADD CONSTRAINT "votes_candidateId_positionId_fkey" FOREIGN KEY ("candidateId", "positionId") REFERENCES "candidates"("id", "positionId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "votes" ADD CONSTRAINT "votes_voterId_electionId_fkey" FOREIGN KEY ("voterId", "electionId") REFERENCES "voters"("id", "electionId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- 4. Audit rows always carry their election's organisation
-- ---------------------------------------------------------------------------
-- Audit rows are written from ~60 call sites; deriving the tenant in the database means none of them
-- can attribute an election event to the wrong organisation. Rows without an election keep whatever
-- organisation the caller supplied (or none, for platform-level events).
CREATE FUNCTION "audit_logs_set_organization"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."electionId" IS NOT NULL THEN
    SELECT e."organizationId" INTO NEW."organizationId" FROM "elections" e WHERE e."id" = NEW."electionId";
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "audit_logs_set_organization"
BEFORE INSERT OR UPDATE OF "electionId", "organizationId" ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION "audit_logs_set_organization"();

-- ---------------------------------------------------------------------------
-- 5. Row Level Security on, no permissive policies (D-004a)
-- ---------------------------------------------------------------------------
-- Blocks Supabase's Data API roles (anon, authenticated) from every table. The application connects
-- as the table owner, which RLS does not apply to unless FORCE is set, so the server is unaffected.
-- tests/tenancy-foundation.test.ts fails if any table in this schema is ever left without RLS.
DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END
$$;
