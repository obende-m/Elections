import crypto from 'crypto';

// Excludes visually ambiguous characters (0/O, 1/I/L) since this is read aloud/copied by voters.
const SAFE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * One reference number per ballot submission (shared across every position a voter voted on), shown to
 * the voter as their receipt. The prefix is the election's own (ElectionSettings.receiptPrefix); the
 * original system always used "IDA".
 */
export function generateVoteReferenceNumber(prefix: string): string {
  const randomChars = Array.from(crypto.randomBytes(12))
    .map((byte) => SAFE_ALPHABET[byte % SAFE_ALPHABET.length])
    .join('');
  return `${prefix}-${randomChars.slice(0, 4)}-${randomChars.slice(4, 8)}-${randomChars.slice(8, 12)}`;
}
