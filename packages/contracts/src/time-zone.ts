/**
 * Time zone helpers (T-847, F-74). A reply-by date in an invitation means the end of that day where
 * the person is, not at midnight UTC. Pure; uses the runtime's IANA data and treats an unknown or
 * missing zone as UTC, so a bad value never throws on the email path.
 */
export function isTimeZone(zone: string | null | undefined): zone is string {
  if (zone === null || zone === undefined || zone === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** Offset of `zone` from UTC at `instant`, in milliseconds (east is positive). */
function offsetMs(instant: number, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const n = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant at which the wall clock in `zone` reads the given date and time. Correct across
 * clock changes because the offset is read at the instant itself. A wall time that does not exist
 * (the hour skipped in spring) lands one hour later; one that happens twice (autumn) takes the
 * first. Unknown zone means UTC.
 */
export function zonedTimeToInstant(
  wall: {
    readonly year: number;
    readonly month: number;
    readonly day: number;
    readonly hour: number;
    readonly minute: number;
    readonly second: number;
  },
  zone: string | null | undefined,
): Date {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  if (!isTimeZone(zone)) return new Date(asUtc);
  // Two passes settle the offset when the guess falls on the other side of a change.
  let guess = asUtc - offsetMs(asUtc, zone);
  guess = asUtc - offsetMs(guess, zone);
  return new Date(guess);
}

/**
 * The last second (23:59:59) of calendar day `day` (YYYY-MM-DD) in `zone`, as an instant. Correct
 * across clock changes because the offset is read at the instant itself.
 */
export function endOfDayInZone(day: string, zone: string | null | undefined): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  const year = Number(m?.[1]);
  const month = Number(m?.[2]);
  const d = Number(m?.[3]);
  const check = new Date(Date.UTC(year, month - 1, d, 23, 59, 59));
  if (m === null || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== d)
    throw new RangeError('endOfDayInZone: day must be a real date as YYYY-MM-DD');
  return zonedTimeToInstant({ year, month, day: d, hour: 23, minute: 59, second: 59 }, zone);
}

/** The calendar day (YYYY-MM-DD) that `instant` falls on in `zone` (UTC when unknown). */
export function dayInZone(instant: Date, zone: string | null | undefined): string {
  const tz = isTimeZone(zone) ? zone : 'UTC';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}
