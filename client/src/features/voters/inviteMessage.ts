/**
 * Message builders that put a link into the admin's hands were removed with Phase 7 (links are only ever
 * sent by the server). What remains formats voting times in an organisation's time zone.
 */

function toDate(value?: string | null): Date | null {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}

/** "Friday 20 November 2026 at 09:00", in the organisation's time zone. */
export function formatVotingTime(value: string | null | undefined, timeZone: string): string | null {
  const d = toDate(value);
  return d ? d.toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone }) : null;
}
