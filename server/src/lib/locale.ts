/**
 * Dates shown to people are always rendered in the ORGANISATION's time zone (Organization.timezone),
 * never the server's (Render runs in UTC) and never a hardcoded one. Replaces the original system's
 * fixed Africa/Lagos / "Nigeria time".
 */
export function formatInZone(value: Date | string | null | undefined, timeZone: string, opts: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return d.toLocaleString('en-GB', { ...opts, timeZone });
  } catch {
    return d.toLocaleString('en-GB', { ...opts, timeZone: 'UTC' });
  }
}

/** Human name of the zone at a given moment, e.g. "West Africa Standard Time"; falls back to the IANA id. */
export function zoneName(timeZone: string, at: Date = new Date()): string {
  try {
    const part = new Intl.DateTimeFormat('en-GB', { timeZone, timeZoneName: 'long' }).formatToParts(at).find((p) => p.type === 'timeZoneName');
    return part?.value ?? timeZone;
  } catch {
    return timeZone;
  }
}

/** Grouped integers ("12,345"), independent of the server locale. */
export const formatCount = (value: number) => value.toLocaleString('en-GB');
