/**
 * Scheduling links and deadlines from an interview-request email (T-506). Deterministic and pure:
 * no model is called. A link is accepted only when it is https, has no user-info part, and its
 * host is a known scheduling host (suffix match on whole labels, so `calendly.com.evil.example` is
 * never one) or a Greenhouse scheduling path. Tracking parameters and fragments are stripped, so
 * the stored link is stable. The queue shows a link as "verified" only when the sender passed
 * authentication (T-502); otherwise the user is told to check the sender first.
 */
import { dayInZone } from '@autopilot/contracts';
import { SCHEDULING_HOSTS, hostMatches } from '../classifier/domains.js';

export type SchedulingProvider = 'calendly' | 'goodtime' | 'greenhouse' | 'other';

export interface SchedulingLink {
  readonly url: string;
  readonly host: string;
  readonly provider: SchedulingProvider;
}

const MAX_SCAN = 20_000;
const MAX_LINKS = 5;
const TRACKING = /^(utm_[a-z]+|gclid|fbclid|mc_[a-z]+|trk|tracking|ref|source|_hsenc|_hsmi)$/i;
const SCHEDULE_PATH = /\/(schedul|interview_schedul|self_schedul|book|booking|appointment)/i;

function providerOf(host: string, path: string): SchedulingProvider | null {
  if (hostMatches(host, ['calendly.com'])) return 'calendly';
  if (hostMatches(host, ['goodtime.io'])) return 'goodtime';
  if (hostMatches(host, ['greenhouse.io']) && SCHEDULE_PATH.test(path)) return 'greenhouse';
  if (hostMatches(host, SCHEDULING_HOSTS)) return 'other';
  return null;
}

/** Cuts trailing sentence punctuation that is not part of a URL. */
function trimUrl(raw: string): string {
  let s = raw;
  while (s.length > 0 && /[.,;:!?)\]}>'"]$/.test(s)) s = s.slice(0, -1);
  return s;
}

export function normalizeSchedulingUrl(raw: string): SchedulingLink | null {
  let u: URL;
  try {
    u = new URL(trimUrl(raw));
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') return null;
  if (u.port !== '') return null;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  const provider = providerOf(host, u.pathname);
  if (provider === null) return null;
  const keep = [...u.searchParams].filter(([k]) => !TRACKING.test(k));
  u.hash = '';
  u.search = '';
  for (const [k, v] of keep) u.searchParams.append(k, v);
  let path = u.pathname;
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
  const query = u.searchParams.toString();
  return { url: `https://${host}${path}${query === '' ? '' : `?${query}`}`, host, provider };
}

/** Every distinct scheduling link in the text, in order of appearance (at most five). */
export function extractSchedulingLinks(text: string): SchedulingLink[] {
  const out: SchedulingLink[] = [];
  const seen = new Set<string>();
  for (const m of text.slice(0, MAX_SCAN).matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    const link = normalizeSchedulingUrl(m[0]);
    if (link === null || seen.has(link.url)) continue;
    seen.add(link.url);
    out.push(link);
    if (out.length >= MAX_LINKS) break;
  }
  return out;
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const day = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);

/**
 * The reply-by date in the email, as a calendar day (the same day in any zone: it is a date, not an
 * instant), or null. Words relative to the day it arrived ("by Friday", "within 3 days") count from
 * that day in the person's `zone`, not in UTC (T-847); null means UTC. Understood forms: "by December
 * 23[, 2026]", "by 2026-12-23", "by Friday" (the next one after the received day), "within 3
 * days", "within 48 hours". The earliest date found wins.
 */
export function extractDeadline(
  text: string,
  receivedAt: Date,
  zone: string | null = null,
): string | null {
  // The day the email arrived, where the person is, as a UTC midnight to count from.
  const today = new Date(`${dayInZone(receivedAt, zone)}T00:00:00Z`);
  const t = text.slice(0, MAX_SCAN).toLowerCase();
  const found: Date[] = [];
  for (const m of t.matchAll(/\b(?:by|before|no later than|until)\s+(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (!Number.isNaN(d.getTime())) found.push(d);
  }
  const monthAlt = MONTHS.map((x) => x.slice(0, 3)).join('|');
  const re = new RegExp(
    `\\b(?:by|before|no later than|until)\\s+(?:end of day\\s+)?(${monthAlt})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`,
    'g',
  );
  for (const m of t.matchAll(re)) {
    const mon = MONTHS.findIndex((x) => x.startsWith(m[1] ?? ''));
    let year = m[3] === undefined ? today.getUTCFullYear() : Number(m[3]);
    let d = new Date(Date.UTC(year, mon, Number(m[2])));
    if (m[3] === undefined && d.getTime() < today.getTime() - 86_400_000) {
      year += 1;
      d = new Date(Date.UTC(year, mon, Number(m[2])));
    }
    if (d.getUTCMonth() === mon) found.push(d);
  }
  for (const m of t.matchAll(
    /\b(?:by|before|no later than)\s+(?:end of day\s+|eod\s+|close of business\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g,
  )) {
    const target = WEEKDAYS.indexOf(m[1] ?? '');
    const delta = (target - today.getUTCDay() + 7) % 7 || 7;
    found.push(addDays(today, delta));
  }
  for (const m of t.matchAll(
    /\bwithin\s+(?:the next\s+)?(\d{1,3})\s+(hours?|days?|business days?)\b/g,
  )) {
    const n = Number(m[1]);
    const unit = m[2] ?? '';
    const days = unit.startsWith('hour')
      ? Math.ceil(n / 24)
      : unit.startsWith('business')
        ? Math.ceil((n * 7) / 5)
        : n;
    found.push(addDays(today, days));
  }
  if (found.length === 0) return null;
  found.sort((a, b) => a.getTime() - b.getTime());
  return day(found[0] as Date);
}
