/**
 * Interview times on the phone (T-927 AC 2): shown in the phone's own time zone with the zone
 * named, and typed in that zone. The API holds UTC; `toIso` (shared with web) does the conversion.
 */
import { toIso } from '@autopilot/app-client/interviews';

/** "Dec 30, 2026 at 3:00 PM PST" (the exact shape follows the phone's language). `timeZone` is for tests; leave it out to use the phone's. */
export function formatInterviewTime(iso: string, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    ...(timeZone === undefined ? {} : { timeZone }),
  }).format(new Date(iso));
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const TIME = /^(\d{2}):(\d{2})$/u;

/**
 * The UTC time for a date (`2026-12-30`) and a 24-hour time (`15:00`) typed in the phone's zone, or
 * null when either does not read as a real date and time. The zone offset is the one in force on
 * that day, so a time after a clock change still lands right.
 */
export function scheduleIso(date: string, time: string): string | null {
  const d = DATE.exec(date.trim());
  const t = TIME.exec(time.trim());
  if (d === null || t === null) return null;
  const [y, mo, day, h, mi] = [d[1], d[2], d[3], t[1], t[2]].map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const local = new Date(y, mo - 1, day, h, mi);
  const real =
    local.getFullYear() === y &&
    local.getMonth() === mo - 1 &&
    local.getDate() === day &&
    local.getHours() === h &&
    local.getMinutes() === mi;
  if (!real) return null;
  return toIso(`${d[0]}T${t[0]}`, String(local.getTimezoneOffset()));
}
