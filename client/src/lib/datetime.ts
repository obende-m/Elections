/**
 * Helpers for <input type="datetime-local"> <-> ISO-8601 UTC conversion.
 * The input's value is a wall-clock time with no zone ("2026-05-01T09:30"); the API stores UTC ISO strings.
 * Schedules are entered in the ORGANISATION's time zone, not the device's: a committee member travelling,
 * or using a laptop set to another zone, must still schedule 09:00 Lagos time as 09:00 Lagos time.
 */

const pad = (n: number) => String(n).padStart(2, '0');
const INPUT_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/;

function deviceZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** The wall-clock parts of an instant in a time zone. */
function wallClock(date: Date, timeZone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map((p) => [p.type, p.value])
  );
  return { y: Number(parts.year), mo: Number(parts.month), d: Number(parts.day), h: Number(parts.hour) % 24, mi: Number(parts.minute), s: Number(parts.second) };
}

/** Offset of `timeZone` from UTC at `date`, in ms (e.g. +3_600_000 for Lagos). */
function offsetAt(date: Date, timeZone: string): number {
  const w = wallClock(date, timeZone);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(date.getTime() / 1000) * 1000;
}

/** True when the value is a well-formed datetime-local string. */
export function isValidLocalInput(value: string | null | undefined): boolean {
  return Boolean(value && INPUT_PATTERN.test(value) && !Number.isNaN(new Date(`${value}Z`).getTime()));
}

/** ISO string (UTC) -> value for a datetime-local input, as wall-clock time in `timeZone`. '' for null/invalid. */
export function isoToLocalInput(iso: string | null | undefined, timeZone: string = deviceZone()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const w = wallClock(d, timeZone);
  return `${w.y}-${pad(w.mo)}-${pad(w.d)}T${pad(w.h)}:${pad(w.mi)}`;
}

/**
 * datetime-local value, read as wall-clock time in `timeZone` -> ISO string in UTC. null for ''/invalid.
 * A time that does not exist (skipped by a daylight-saving change) moves forward by the size of the gap.
 */
export function localInputToIso(value: string | null | undefined, timeZone: string = deviceZone()): string | null {
  if (!value) return null;
  const m = INPUT_PATTERN.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  const asUtc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s ?? 0));
  if (Number.isNaN(asUtc)) return null;
  // Near a daylight-saving change the offset depends on the answer, so try the offsets on both sides.
  const first = asUtc - offsetAt(new Date(asUtc), timeZone);
  const second = asUtc - offsetAt(new Date(first), timeZone);
  const candidates = [...new Set([first, second])].sort((a, b) => a - b);
  // The earliest instant that shows exactly this wall-clock time (an ambiguous autumn time = the first one);
  // none does when the time was skipped in spring, and then the later instant moves it forward by the gap.
  const exact = candidates.find((t) => isoToLocalInput(new Date(t).toISOString(), timeZone) === value.slice(0, 16));
  return new Date(exact ?? candidates[candidates.length - 1]!).toISOString();
}

/** e.g. "Africa/Lagos (GMT+1)": shown next to schedule fields so admins know which zone they are entering. */
export function timezoneLabel(timeZone: string = deviceZone(), at: Date = new Date()): string {
  let offset: string | undefined;
  try {
    offset = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value;
  } catch {
    offset = undefined;
  }
  return offset ? `${timeZone} (${offset})` : timeZone;
}

/** A date and time shown in `timeZone`, e.g. "3 Dec 2026, 20:00". */
export function formatInZone(iso: string | null | undefined, timeZone: string, options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  try {
    return d.toLocaleString(undefined, { ...options, timeZone });
  } catch {
    return d.toLocaleString(undefined, options);
  }
}
