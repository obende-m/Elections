-- Phase 6: per-election settings live in the (previously unused) elections.settings JSON column.
-- Data-only migration: elections that exist before this point came from the original single-organisation
-- system, whose code always produced "IDA-" receipts, labelled voters by "Membership number" and grouped
-- them by "Ward". Recording exactly that keeps their behaviour unchanged. Elections created afterwards get
-- their settings from the application (src/lib/electionSettings.ts). No schema change; no row deleted.
UPDATE "elections"
SET "settings" = jsonb_build_object(
  'receiptPrefix', 'IDA',
  'voterInstructions', NULL,
  'voterIdLabel', 'Membership number',
  'voterGroupLabel', 'Ward'
)
WHERE "settings" IS NULL
  AND "organizationId" = '00000000-0000-4000-8000-000000000001';
-- Any other organisation's election without settings simply reads the application defaults.
