/**
 * The calendar file for an event registration (docs/design/T-835.md 4.1): UTC instants, one fixed
 * UID per registration and a rising SEQUENCE, so a changed time updates the entry in the person's
 * calendar. Text is escaped and lines are folded at 75 octets (RFC 5545 3.1, 3.3.11).
 */

export interface CalendarEvent {
  readonly registrationId: string;
  /** Bumps whenever the time, place or title changes. */
  readonly sequence: number;
  readonly title: string;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly location?: string | undefined;
  readonly description?: string | undefined;
  readonly url?: string | undefined;
  /** The moment the file was made (DTSTAMP). */
  readonly now: Date;
  readonly cancelled?: boolean | undefined;
}

const ENC = new TextEncoder();

const utc = (d: Date): string =>
  d
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');

const escapeText = (s: string): string =>
  s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = ENC.encode(ch).length;
    // The continuation line starts with one space, so it holds 74 octets of text.
    if (bytes + n > (out.length === 0 ? 75 : 74)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/** A `text/calendar` body. `registrationId` must be a uuid: it is the whole UID. */
export function calendarFile(e: CalendarEvent): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Autopilot//Events//EN',
    'CALSCALE:GREGORIAN',
    `METHOD:${e.cancelled === true ? 'CANCEL' : 'PUBLISH'}`,
    'BEGIN:VEVENT',
    `UID:${e.registrationId}@events.autopilot`,
    `SEQUENCE:${String(e.sequence)}`,
    `DTSTAMP:${utc(e.now)}`,
    `DTSTART:${utc(e.startsAt)}`,
    `DTEND:${utc(e.endsAt)}`,
    `SUMMARY:${escapeText(e.title)}`,
    `STATUS:${e.cancelled === true ? 'CANCELLED' : 'CONFIRMED'}`,
  ];
  if (e.location !== undefined && e.location !== '')
    lines.push(`LOCATION:${escapeText(e.location)}`);
  if (e.description !== undefined && e.description !== '')
    lines.push(`DESCRIPTION:${escapeText(e.description)}`);
  if (e.url !== undefined && e.url !== '') lines.push(`URL:${e.url}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

/** "Add to Google Calendar" link: the same instants, no account needed. */
export function googleCalendarLink(e: CalendarEvent): string {
  const q: [string, string][] = [
    ['action', 'TEMPLATE'],
    ['text', e.title],
    ['dates', `${utc(e.startsAt)}/${utc(e.endsAt)}`],
  ];
  if (e.location !== undefined && e.location !== '') q.push(['location', e.location]);
  if (e.description !== undefined && e.description !== '') q.push(['details', e.description]);
  return `https://calendar.google.com/calendar/render?${q
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&')}`;
}
