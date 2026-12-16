import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { prisma } from './prisma';

/**
 * Phone numbers on a voter roll (D-034, D-035). Members can live anywhere, so every number is turned into its
 * full international form (E.164, "+447911123456") when it is entered, checked against that country's numbering
 * rules, and messages go to exactly that number:
 * - "+44 7911 123456" or "0044 7911 123456": any country, as written;
 * - "0803 123 4567" (no country code): read with the organisation's default calling code
 *   (Organisation settings), else WHATSAPP_DEFAULT_COUNTRY_CODE, else 234;
 * - "447911123456" (country code without "+"): accepted when it is not a valid local number.
 */

export const FALLBACK_CALLING_CODE = '234';

export function serverCallingCode(): string {
  return process.env.WHATSAPP_DEFAULT_COUNTRY_CODE || FALLBACK_CALLING_CODE;
}

/** The calling code used for an organisation's numbers written without one. */
export async function callingCodeFor(organizationId: string): Promise<string> {
  const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { defaultCountryCode: true } });
  return org?.defaultCountryCode || serverCallingCode();
}

export type ParsedPhone = { kind: 'none' } | { kind: 'valid'; e164: string } | { kind: 'invalid' };

export function parsePhone(input: string | null | undefined, defaultCallingCode: string = serverCallingCode()): ParsedPhone {
  const raw = (input ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (!digits) return { kind: 'none' };
  const text = raw.startsWith('+') ? raw : digits.startsWith('00') ? `+${digits.slice(2)}` : raw;
  const local = parsePhoneNumberFromString(text, { defaultCallingCode });
  if (local?.isValid()) return { kind: 'valid', e164: local.number };
  if (!text.startsWith('+')) {
    const international = parsePhoneNumberFromString(`+${digits}`);
    if (international?.isValid()) return { kind: 'valid', e164: international.number };
  }
  return { kind: 'invalid' };
}

/** What an admin is told when a number cannot be used. */
export function invalidPhoneMessage(input: string, defaultCallingCode: string): string {
  return `"${input}" is not a valid phone number for +${defaultCallingCode}. For a number in another country, write it with its country code, e.g. +44 7911 123456.`;
}

/**
 * The key two voters' numbers are compared by: the international number. Rows stored before numbers were
 * checked (D-035) may hold something that is not a valid number; those are compared by their digits.
 */
export function voterPhoneKey(phone: string | null | undefined, defaultCallingCode: string = serverCallingCode()): string | null {
  const parsed = parsePhone(phone, defaultCallingCode);
  if (parsed.kind === 'valid') return parsed.e164;
  if (parsed.kind === 'none') return null;
  return (phone ?? '').replace(/\D/g, '') || null;
}

/** Where to send a message for a voter: their checked international number, or null. */
export function dialableNumber(voter: { phone: string | null; phoneKey?: string | null }): string | null {
  if (voter.phoneKey?.startsWith('+')) return voter.phoneKey;
  if (voter.phoneKey) return null; // stored before checking and not a real number
  const parsed = parsePhone(voter.phone);
  return parsed.kind === 'valid' ? parsed.e164 : null;
}
