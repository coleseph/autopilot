/**
 * Calendar invitation reader (T-847 AC 3 and 5). An interview invitation often carries a
 * `text/calendar` part with the real time, zone, place, link and people. This reads it as data: a
 * bounded, linear scan that never throws, never follows a link and never sends anything to a model.
 * Only the fields below leave this function; the raw text is dropped by the caller.
 *
 * Rules: a time is returned only when the zone is known (a floating time, an unknown zone or an
 * all-day date has no start, because a guessed time is worse than none); a meeting link is kept only
 * from a trusted sender and only on a known video host over https; people are names, never
 * addresses, and the person's own address is left out.
 */
import { isTimeZone, zonedTimeToInstant } from '@autopilot/contracts';

const MAX_INPUT = 64_000;
const MAX_LINES = 600;
const MAX_INTERVIEWERS = 5;

type InvitationMethod = 'request' | 'cancel' | 'reply' | 'other';
type InterviewFormat = 'video' | 'phone' | 'onsite';

export interface Invitation {
  readonly method: InvitationMethod;
  /** The calendar's id for the event: a reschedule or cancellation carries the same one. */
  readonly uid: string;
  /** Rises with each change the organizer sends; a lower number than the stored one is stale. */
  readonly sequence: number;
  readonly cancelled: boolean;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  /** The IANA zone the invitation was written in, when it named one that is known. */
  readonly timeZone: string | null;
  readonly location: string | null;
  readonly meetingUrl: string | null;
  readonly format: InterviewFormat | null;
  readonly interviewers: readonly string[];
  /**
   * The ORGANIZER address, lower case, read in memory only: the database turns it into a keyed hash
   * and never stores it (T-847 AC 3). Null when the invitation names none.
   */
  readonly organizer: string | null;
}

export interface InvitationOptions {
  /** The person's own addresses: they are not an interviewer. */
  readonly selfEmails: readonly string[];
  /** True only when the sender passed authentication (as for scheduling links, T-506). */
  readonly trustLinks: boolean;
}

/** Windows names that Outlook writes in TZID, mapped to IANA. Anything else unknown has no start. */
const WINDOWS_ZONES: Readonly<Record<string, string>> = {
  'pacific standard time': 'America/Los_Angeles',
  'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix',
  'central standard time': 'America/Chicago',
  'eastern standard time': 'America/New_York',
  'alaskan standard time': 'America/Anchorage',
  'hawaiian standard time': 'Pacific/Honolulu',
  'gmt standard time': 'Europe/London',
  'w. europe standard time': 'Europe/Berlin',
  'romance standard time': 'Europe/Paris',
  'india standard time': 'Asia/Kolkata',
  'tokyo standard time': 'Asia/Tokyo',
  'singapore standard time': 'Asia/Singapore',
  'aus eastern standard time': 'Australia/Sydney',
  utc: 'UTC',
};

const VIDEO_HOSTS = [
  'zoom.us',
  'zoom.com',
  'zoomgov.com',
  'meet.google.com',
  'teams.microsoft.com',
  'teams.live.com',
  'webex.com',
  'whereby.com',
  'around.co',
  'gotomeeting.com',
  'goto.com',
  'bluejeans.com',
  'chime.aws',
  'hirevue.com',
  'codesignal.com',
  'coderpad.io',
  'hackerrank.com',
];

interface Prop {
  readonly name: string;
  readonly params: ReadonlyMap<string, string>;
  readonly value: string;
}

/** Splits `s` at `sep`, ignoring separators inside double quotes. Linear. */
function splitUnquoted(s: string, sep: string, limit = Infinity): string[] {
  const out: string[] = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < s.length && out.length < limit - 1; i += 1) {
    const ch = s[i];
    if (ch === '"') quoted = !quoted;
    else if (ch === sep && !quoted) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

function parseLine(line: string): Prop | null {
  const [head, ...rest] = splitUnquoted(line, ':', 2);
  if (head === undefined || rest.length === 0) return null;
  const [name, ...params] = splitUnquoted(head, ';');
  if (name === undefined || name === '') return null;
  const map = new Map<string, string>();
  for (const p of params.slice(0, 20)) {
    const eq = p.indexOf('=');
    if (eq > 0) map.set(p.slice(0, eq).toUpperCase(), p.slice(eq + 1).replace(/^"|"$/g, ''));
  }
  return { name: name.toUpperCase(), params: map, value: rest.join(':') };
}

const unescapeText = (v: string): string =>
  v.replace(/\\([nN,;\\])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

const clean = (v: string, max: number): string => {
  let out = '';
  for (const ch of v.slice(0, max * 2)) {
    const code = ch.codePointAt(0) ?? 0;
    out += (code < 32 && code !== 10) || code === 127 ? ' ' : ch;
  }
  return out.slice(0, max).trim();
};

function zoneOf(tzid: string | undefined): string | null {
  if (tzid === undefined) return null;
  const t = tzid.trim().replace(/^\//, '');
  const mapped = WINDOWS_ZONES[t.toLowerCase()];
  if (mapped !== undefined) return mapped;
  return isTimeZone(t) ? t : null;
}

function timeOf(p: Prop | undefined): { at: Date | null; zone: string | null } {
  if (p === undefined) return { at: null, zone: null };
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(p.value.trim());
  if (m === null) return { at: null, zone: null };
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const probe = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    return { at: null, zone: null };
  if (m[7] === 'Z') return { at: probe, zone: null };
  const zone = zoneOf(p.params.get('TZID'));
  if (zone === null) return { at: null, zone: null }; // floating or unknown: do not guess
  return { at: zonedTimeToInstant({ year, month, day, hour, minute, second }, zone), zone };
}

/** A link on a known video host over https, with no user info and no port; else null. */
function videoLink(text: string): string | null {
  for (const m of text.matchAll(/https?:\/\/[^\s<>"')\]]{1,500}/gi)) {
    let url: URL;
    try {
      url = new URL(m[0].replace(/[.,;]+$/, ''));
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (
      url.protocol === 'https:' &&
      url.username === '' &&
      url.password === '' &&
      url.port === '' &&
      VIDEO_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
    )
      return url.toString();
  }
  return null;
}

function formatOf(location: string | null, meetingUrl: string | null): InterviewFormat | null {
  if (meetingUrl !== null) return 'video';
  if (location === null) return null;
  if (/\b(phone|call|dial)\b|^tel:/i.test(location)) return 'phone';
  if (/^(online|virtual|remote|video|zoom|teams|google meet|webex)\b/i.test(location)) return null;
  return 'onsite';
}

/** The first event of the first calendar in `text`, or null when there is none with a UID. */
function readEvent(text: string): {
  method: InvitationMethod;
  seen: boolean;
  event: Map<string, Prop>;
  people: Prop[];
} {
  const lines = text
    .slice(0, MAX_INPUT)
    .replace(/\r?\n[ \t]/g, '')
    .split(/\r?\n/, MAX_LINES);
  let method: InvitationMethod = 'other';
  let inEvent = false;
  let seen = false;
  const event = new Map<string, Prop>();
  const people: Prop[] = [];
  for (const line of lines) {
    const p = parseLine(line);
    if (p === null) continue;
    if (p.name === 'BEGIN' && p.value.toUpperCase() === 'VEVENT') {
      if (seen) break;
      inEvent = true;
      seen = true;
    } else if (p.name === 'END' && p.value.toUpperCase() === 'VEVENT') inEvent = false;
    else if (!inEvent && p.name === 'METHOD') {
      const v = p.value.trim().toUpperCase();
      method =
        v === 'REQUEST' ? 'request' : v === 'CANCEL' ? 'cancel' : v === 'REPLY' ? 'reply' : 'other';
    } else if (inEvent) {
      if (p.name === 'ORGANIZER' || p.name === 'ATTENDEE') people.push(p);
      else if (!event.has(p.name)) event.set(p.name, p);
    }
  }
  return { method, seen, event, people };
}

export function parseInvitation(text: string, opts: InvitationOptions): Invitation | null {
  const { method, seen, event, people } = readEvent(text);
  const uid = clean(event.get('UID')?.value ?? '', 255);
  if (!seen || uid === '') return null;

  const start = timeOf(event.get('DTSTART'));
  const end = timeOf(event.get('DTEND'));
  const rawLocation = clean(unescapeText(event.get('LOCATION')?.value ?? ''), 200);
  const searchable = [
    event.get('LOCATION')?.value,
    event.get('URL')?.value,
    event.get('X-GOOGLE-CONFERENCE')?.value,
    event.get('DESCRIPTION')?.value,
  ]
    .map((v) => unescapeText(v ?? ''))
    .join('\n');
  const meetingUrl = opts.trustLinks ? videoLink(searchable) : null;
  const location =
    rawLocation === '' || (!opts.trustLinks && /https?:/i.test(rawLocation)) ? null : rawLocation;

  const self = new Set(opts.selfEmails.map((e) => e.toLowerCase()));
  const names: string[] = [];
  for (const p of people) {
    const addr = p.value
      .replace(/^mailto:/i, '')
      .trim()
      .toLowerCase();
    const cn = clean(p.params.get('CN') ?? '', 80);
    if (cn === '' || self.has(addr) || names.includes(cn)) continue;
    names.push(cn);
    if (names.length >= MAX_INTERVIEWERS) break;
  }

  const sequence = Number.parseInt(event.get('SEQUENCE')?.value ?? '0', 10);
  return {
    method,
    uid,
    sequence: Number.isInteger(sequence) ? Math.min(Math.max(sequence, 0), 1_000_000) : 0,
    cancelled:
      method === 'cancel' || event.get('STATUS')?.value.trim().toUpperCase() === 'CANCELLED',
    startsAt: start.at,
    endsAt: end.at,
    timeZone: start.zone,
    location,
    meetingUrl,
    format: formatOf(location, meetingUrl),
    interviewers: names,
    organizer: organizerOf(people),
  };
}

function organizerOf(people: readonly Prop[]): string | null {
  const o = people.find((p) => p.name === 'ORGANIZER');
  if (o === undefined) return null;
  const addr = o.value
    .replace(/^mailto:/i, '')
    .trim()
    .toLowerCase();
  return /^[^\s@]{1,64}@[^\s@]{1,255}$/.test(addr) ? addr : null;
}
