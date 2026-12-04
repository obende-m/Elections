import { z } from 'zod';

/**
 * Per-election configuration, stored in Election.settings (JSON) and always read through
 * readElectionSettings(), so a missing or older value falls back to safe defaults.
 *
 * otpMode SMS requires a configured SMS provider and is enforced by modules/voting/otp.service.ts. Each arrives together with the code that enforces it; a setting without enforcement
 * would claim a protection the platform does not provide (docs/DECISIONS.md D-021).
 */
export const RECEIPT_PREFIX_PATTERN = /^[A-Z]{2,10}$/; // letters only: receipt lookup (normalizeReference) relies on it

export const electionSettingsSchema = z.object({
  /**
   * SECRET: votes never name the voter and are written only by the ballot box's counting batches
   * (lib/ballotBox.ts). OPEN: votes name the voter (committee-only Vote Records). New elections are created
   * SECRET; a stored election without the key reads as OPEN, which is what every election was before
   * secret ballots existed. Frozen once the first ballot is cast.
   */
  ballotSecrecy: z.enum(['SECRET', 'OPEN']).default('OPEN'),
  /** SMS: voters confirm a code sent to their registered phone before the ballot opens. Frozen once voting starts. */
  otpMode: z.enum(['OFF', 'SMS']).default('OFF'),
  /** Shown at the start of every ballot receipt, e.g. "HSS" -> HSS-7KQ4-M2XP-9HTA. Frozen once voting starts. */
  receiptPrefix: z.string().trim().toUpperCase().regex(RECEIPT_PREFIX_PATTERN, '2-10 letters').default('VOTE'),
  /** Plain-text guidance shown to voters before they open the ballot. */
  voterInstructions: z.string().trim().max(2000).nullable().default(null),
  /** What this organisation calls the voter identifier (membership number, student ID, staff number…). */
  voterIdLabel: z.string().trim().min(1).max(40).default('Membership number'),
  /** Label of the optional grouping field (ward, class, department, parish…). Null hides the field. */
  voterGroupLabel: z.string().trim().min(1).max(40).nullable().default(null),
});

export type ElectionSettings = z.infer<typeof electionSettingsSchema>;

/** Partial update payload: every field optional; '' clears a nullable text field. */
export const electionSettingsPatchSchema = z
  .object({
    ballotSecrecy: z.enum(['SECRET', 'OPEN']),
    otpMode: z.enum(['OFF', 'SMS']),
    receiptPrefix: z.string().trim().toUpperCase().regex(RECEIPT_PREFIX_PATTERN, '2-10 letters'),
    voterInstructions: z.string().trim().max(2000).nullable().transform((v) => (v ? v : null)),
    voterIdLabel: z.string().trim().min(1).max(40),
    voterGroupLabel: z.string().trim().max(40).nullable().transform((v) => (v ? v : null)),
  })
  .partial()
  .strict();

export type ElectionSettingsPatch = z.infer<typeof electionSettingsPatchSchema>;

/** Tolerant read: unknown keys dropped, invalid or missing values replaced by defaults. */
export function readElectionSettings(raw: unknown): ElectionSettings {
  const base = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const defaults = electionSettingsSchema.parse({});
  const out: ElectionSettings = { ...defaults };
  for (const key of Object.keys(defaults) as (keyof ElectionSettings)[]) {
    const single = electionSettingsSchema.shape[key].safeParse(base[key]);
    if (single.success) (out as Record<string, unknown>)[key] = single.data;
  }
  return out;
}

/** A sensible default receipt prefix from the organisation's name: initials of its words ("Hillside Secondary School" -> "HSS"). */
export function defaultReceiptPrefix(organizationName: string): string {
  const words = organizationName.toUpperCase().normalize('NFKD').replace(/[^A-Z ]+/g, ' ').split(/\s+/).filter(Boolean);
  let prefix = words.map((w) => w[0]).join('').slice(0, 6);
  if (prefix.length < 2) prefix = (words[0] ?? 'VOTE').slice(0, 4);
  if (!RECEIPT_PREFIX_PATTERN.test(prefix)) prefix = 'VOTE';
  return prefix;
}
