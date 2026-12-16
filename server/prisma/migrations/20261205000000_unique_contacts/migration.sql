-- One account per email ignoring letter case, and no two voters on one election's roll sharing a phone
-- number (D-034). The migration stops with a clear message if existing data
-- breaks either rule: list the pairs with `npx ts-node --transpile-only scripts/find-duplicate-contacts.ts`,
-- fix them, and run it again (after `prisma migrate resolve --rolled-back 20261205000000_unique_contacts`).
-- Every statement can safely run twice.

DO $$
DECLARE n integer;
BEGIN
  SELECT COUNT(*) INTO n FROM (SELECT lower(email) FROM "users" GROUP BY lower(email) HAVING COUNT(*) > 1) d;
  IF n > 0 THEN
    RAISE EXCEPTION '% email address(es) are used by more than one account (ignoring letter case). Run scripts/find-duplicate-contacts.ts, merge or rename them, then migrate again.', n;
  END IF;
END $$;

ALTER TABLE "voters" ADD COLUMN IF NOT EXISTS "phoneKey" TEXT;

-- Existing numbers were stored as typed. Their key follows the rules used to send to them until now, with the
-- organisation's default calling code (else 234) for numbers written without one: 080…, 234 80… and +234 80…
-- are one number. A value that cannot be a real number is compared by its digits. New and edited numbers are
-- checked and stored in international form by the application (lib/phoneKey.ts, D-035).
UPDATE "voters" v SET "phoneKey" = k.key
FROM (
  SELECT id,
         CASE
           WHEN d.normal IS NOT NULL AND length(d.normal) BETWEEN 11 AND 15 THEN '+' || d.normal
           ELSE NULLIF(d.digits, '')
         END AS key
  FROM (
    SELECT id, digits,
           CASE
             WHEN digits = '' THEN NULL
             WHEN raw LIKE '+%' THEN digits
             WHEN digits LIKE '00%' THEN substr(digits, 3)
             WHEN digits LIKE '0%' THEN cc || substr(digits, 2)
             WHEN digits NOT LIKE cc || '%' AND length(digits) <= 10 THEN cc || digits
             ELSE digits
           END AS normal
    FROM (
      SELECT v2.id, btrim(v2.phone) AS raw, regexp_replace(v2.phone, '\D', '', 'g') AS digits,
             COALESCE(NULLIF(o."defaultCountryCode", ''), '234') AS cc
      FROM "voters" v2 JOIN "organizations" o ON o.id = v2."organizationId"
      WHERE v2.phone IS NOT NULL
    ) p
  ) d
) k
WHERE v.id = k.id;

DO $$
DECLARE n integer;
BEGIN
  SELECT COUNT(*) INTO n FROM (SELECT 1 FROM "voters" WHERE "phoneKey" IS NOT NULL GROUP BY "electionId", "phoneKey" HAVING COUNT(*) > 1) d;
  IF n > 0 THEN
    RAISE EXCEPTION '% phone number(s) are shared by more than one voter in the same election. Run scripts/find-duplicate-contacts.ts, correct them, then migrate again.', n;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "voters_electionId_phoneKey_key" ON "voters"("electionId", "phoneKey");
CREATE UNIQUE INDEX IF NOT EXISTS "users_email_lower_key" ON "users"(lower("email"));
