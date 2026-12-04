import crypto from 'node:crypto';

/**
 * Encryption for provider credentials an organisation gives the platform (its own Resend API key and
 * webhook secret). AES-256-GCM, with a key derived from TOKEN_ENCRYPTION_KEY for this purpose only.
 *
 * Each ciphertext is bound to its organisation (as authenticated data): a value copied into another
 * organisation's row does not decrypt. Rotating TOKEN_ENCRYPTION_KEY makes stored credentials
 * unreadable; the organisation then simply enters them again (openSecret returns null, never throws).
 */
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function key(): Buffer {
  const master = process.env.TOKEN_ENCRYPTION_KEY;
  if (!master || master.length !== 64) throw new Error('TOKEN_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)');
  return Buffer.from(crypto.hkdfSync('sha256', Buffer.from(master, 'hex'), Buffer.alloc(0), Buffer.from('election-platform/provider-credentials/v1'), 32));
}

export function sealSecret(plaintext: string, organizationId: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  cipher.setAAD(Buffer.from(`org:${organizationId}`));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

export function openSecret(sealed: string | null | undefined, organizationId: string): string | null {
  if (!sealed) return null;
  try {
    const raw = Buffer.from(sealed, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), raw.subarray(0, IV_LENGTH));
    decipher.setAAD(Buffer.from(`org:${organizationId}`));
    decipher.setAuthTag(raw.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([decipher.update(raw.subarray(IV_LENGTH + TAG_LENGTH)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** "re_…AbCd": enough for a person to recognise which key is stored, useless to anyone else. */
export function secretHint(value: string): string {
  const prefix = value.match(/^[a-z]+_/)?.[0] ?? '';
  return `${prefix}…${value.slice(-4)}`;
}
