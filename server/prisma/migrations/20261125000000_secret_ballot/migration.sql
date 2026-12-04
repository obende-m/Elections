-- Phase 9: secret-ballot mode (docs/DECISIONS.md D-011, D-022). Additive; no existing value changes.

-- Secret-ballot votes carry no voter. Open-ballot votes keep voterId exactly as before.
ALTER TABLE "votes" ALTER COLUMN "voterId" DROP NOT NULL;

-- The ballot box: encrypted ballots awaiting their counting batch (no voter, no timestamp).
CREATE TABLE "pending_ballots" (
    "id" TEXT NOT NULL,
    "electionId" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "payload" TEXT NOT NULL,

    CONSTRAINT "pending_ballots_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "pending_ballots_electionId_idx" ON "pending_ballots"("electionId");
ALTER TABLE "pending_ballots" ADD CONSTRAINT "pending_ballots_electionId_organizationId_fkey" FOREIGN KEY ("electionId", "organizationId") REFERENCES "elections"("id", "organizationId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "pending_ballots" ENABLE ROW LEVEL SECURITY;

-- Defence in depth: whatever the application does, the database refuses a vote that names its voter in
-- an election configured as SECRET.
CREATE FUNCTION "votes_enforce_secret_ballot"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."voterId" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "elections" e WHERE e."id" = NEW."electionId" AND e."settings"->>'ballotSecrecy' = 'SECRET'
  ) THEN
    RAISE EXCEPTION 'secret-ballot election: a vote may not reference its voter' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "votes_enforce_secret_ballot"
BEFORE INSERT OR UPDATE OF "voterId" ON "votes"
FOR EACH ROW EXECUTE FUNCTION "votes_enforce_secret_ballot"();

-- Elections of the original system were open-ballot by committee decision and their votes already name
-- voters: record that explicitly so they can never be read as secret.
UPDATE "elections"
SET "settings" = COALESCE("settings", '{}'::jsonb) || jsonb_build_object('ballotSecrecy', 'OPEN')
WHERE "organizationId" = '00000000-0000-4000-8000-000000000001'
  AND ("settings" IS NULL OR NOT ("settings" ? 'ballotSecrecy'));
