/**
 * Notification preferences and quiet hours (T-509). Stored in
 * user_settings.notification_prefs / quiet_hours / timezone (all S1).
 *
 * Invalid or missing stored values fall back to the defaults below, never to
 * "send everything": a corrupt row must not turn a quiet user into a noisy one.
 */
import { z } from 'zod';
import { ACCOUNT_KINDS, CHANNELS, KINDS, URGENT_KINDS, type Channel, type Kind } from './kinds.js';

const ChannelFlags = z.object({ email: z.boolean(), push: z.boolean() }).partial().strict();

export const NotificationPrefsSchema = z
  .object({
    kinds: z
      .object({
        needs_you: ChannelFlags,
        interview: ChannelFlags,
        status_change: ChannelFlags,
        digest: ChannelFlags,
        ready_on_computer: ChannelFlags,
        new_matches: ChannelFlags,
      })
      .partial()
      .strict()
      .default({}),
    /** Local hour (0-23) the daily digest goes out. */
    digestHour: z.int().min(0).max(23).default(8),
  })
  .strict();
export type NotificationPrefs = z.infer<typeof NotificationPrefsSchema>;

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const QuietHoursSchema = z.object({ enabled: z.boolean(), start: HHMM, end: HHMM }).strict();
export type QuietHours = z.infer<typeof QuietHoursSchema>;

export const DEFAULT_CHANNELS: Record<Kind, Record<Channel, boolean>> = {
  needs_you: { email: true, push: true },
  interview: { email: true, push: true },
  status_change: { email: false, push: false },
  digest: { email: true, push: false },
  export_ready: { email: true, push: false },
  billing_blocked: { email: true, push: false },
  ready_on_computer: { email: false, push: true },
  new_matches: { email: true, push: true },
  new_sign_in: { email: true, push: false },
  send_route_paused: { email: true, push: false },
  visibility_ending: { email: true, push: false },
  employer_unverified: { email: true, push: false },
  event_reminder: { email: true, push: true },
};
export const DEFAULT_QUIET: QuietHours = { enabled: true, start: '22:00', end: '07:00' };
export const DEFAULT_TIMEZONE = 'UTC';

export interface ResolvedPrefs {
  readonly channels: Record<Kind, Record<Channel, boolean>>;
  readonly digestHour: number;
  readonly quiet: QuietHours;
  readonly timezone: string;
}

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function resolvePrefs(raw: {
  notificationPrefs: unknown;
  quietHours: unknown;
  timezone: string | null;
}): ResolvedPrefs {
  const prefs = NotificationPrefsSchema.safeParse(raw.notificationPrefs ?? {});
  const quiet = QuietHoursSchema.safeParse(raw.quietHours);
  const channels = structuredClone(DEFAULT_CHANNELS);
  if (prefs.success) {
    for (const kind of KINDS) {
      if (ACCOUNT_KINDS.has(kind)) continue;
      Object.assign(channels[kind], prefs.data.kinds[kind as keyof typeof prefs.data.kinds] ?? {});
    }
  }
  const timezone =
    raw.timezone !== null && validTimezone(raw.timezone) ? raw.timezone : DEFAULT_TIMEZONE;
  return {
    channels,
    digestHour: prefs.success ? prefs.data.digestHour : 8,
    quiet: quiet.success ? quiet.data : DEFAULT_QUIET,
    timezone,
  };
}

function minutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/** Local wall-clock parts of `at` in `timezone`. */
export function localParts(
  at: Date,
  timezone: string,
): { minutes: number; hour: number; date: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00';
  const hour = Number(get('hour'));
  return {
    hour,
    minutes: hour * 60 + Number(get('minute')),
    date: `${get('year')}-${get('month')}-${get('day')}`,
  };
}

export function inQuietHours(at: Date, quiet: QuietHours, timezone: string): boolean {
  if (!quiet.enabled) return false;
  const now = localParts(at, timezone).minutes;
  const start = minutesOfDay(quiet.start);
  const end = minutesOfDay(quiet.end);
  if (start === end) return false;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Earliest instant at or after `at` that is outside quiet hours (stepping by minute, at most 24 h). */
export function quietEndsAt(at: Date, quiet: QuietHours, timezone: string): Date {
  if (!inQuietHours(at, quiet, timezone)) return at;
  const t = new Date(at.getTime());
  t.setUTCSeconds(0, 0);
  for (let i = 0; i < 24 * 60; i++) {
    t.setUTCMinutes(t.getUTCMinutes() + 1);
    if (!inQuietHours(t, quiet, timezone)) return t;
  }
  return t;
}

export type Decision =
  | { readonly action: 'send'; readonly channels: readonly Channel[] }
  | { readonly action: 'defer'; readonly until: Date; readonly channels: readonly Channel[] }
  | { readonly action: 'skip' };

export function decide(kind: Kind, prefs: ResolvedPrefs, now: Date): Decision {
  const channels = CHANNELS.filter((c) => prefs.channels[kind][c]);
  if (channels.length === 0) return { action: 'skip' };
  if (!URGENT_KINDS.has(kind) && inQuietHours(now, prefs.quiet, prefs.timezone)) {
    return { action: 'defer', until: quietEndsAt(now, prefs.quiet, prefs.timezone), channels };
  }
  return { action: 'send', channels };
}
