-- Phase 2.2: platform roles, organisation memberships, organisation-scoped authorisation.
-- Additive and data-preserving (D-006). The original global users.role column is kept (read-only,
-- exposed to Prisma as legacyRole) and copied into memberships of the legacy organisation.

CREATE TYPE "PlatformRole" AS ENUM ('PLATFORM_SUPER_ADMIN', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT');
CREATE TYPE "OrgRole" AS ENUM ('ORG_OWNER', 'ORG_ADMIN', 'COMMITTEE_CHAIR', 'COMMITTEE_MEMBER', 'ELECTION_OFFICER', 'AUDITOR');
CREATE TYPE "MembershipStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

-- Audit rows now record organisation and platform roles too, so the column becomes free text.
-- Converted in place: every existing value is kept verbatim.
ALTER TABLE "audit_logs" ALTER COLUMN "actorRole" TYPE TEXT USING "actorRole"::text;

ALTER TABLE "users" ADD COLUMN "platformRole" "PlatformRole";
ALTER TABLE "users" ALTER COLUMN "role" DROP NOT NULL;
ALTER TABLE "users" ALTER COLUMN "role" DROP DEFAULT;

CREATE TABLE "organization_memberships" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "OrgRole" NOT NULL,
    "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_memberships_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "organization_memberships_organizationId_role_idx" ON "organization_memberships"("organizationId", "role");
CREATE UNIQUE INDEX "organization_memberships_userId_organizationId_key" ON "organization_memberships"("userId", "organizationId");

ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "organization_memberships" ADD CONSTRAINT "organization_memberships_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "organization_memberships" ENABLE ROW LEVEL SECURITY;

-- Legacy accounts become members of the legacy organisation with exactly the powers they had:
--   SUPER_ADMIN -> ORG_OWNER, ELECTION_COMMITTEE -> COMMITTEE_MEMBER, ADMIN -> ELECTION_OFFICER.
-- Nobody becomes a platform administrator by migration; the bootstrap seed decides that explicitly.
-- Deactivated accounts keep their membership (suspended), so history stays attributable.
INSERT INTO "organization_memberships" ("id", "organizationId", "userId", "role", "status", "createdAt", "updatedAt")
SELECT
  md5('legacy-membership:' || u."id"),
  '00000000-0000-4000-8000-000000000001',
  u."id",
  CASE u."role"
    WHEN 'SUPER_ADMIN' THEN 'ORG_OWNER'::"OrgRole"
    WHEN 'ELECTION_COMMITTEE' THEN 'COMMITTEE_MEMBER'::"OrgRole"
    ELSE 'ELECTION_OFFICER'::"OrgRole"
  END,
  CASE WHEN u."isActive" THEN 'ACTIVE'::"MembershipStatus" ELSE 'SUSPENDED'::"MembershipStatus" END,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "users" u
WHERE u."role" IN ('SUPER_ADMIN', 'ELECTION_COMMITTEE', 'ADMIN')
  AND EXISTS (SELECT 1 FROM "organizations" WHERE "id" = '00000000-0000-4000-8000-000000000001');
