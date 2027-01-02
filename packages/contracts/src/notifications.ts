/**
 * Web push subscription contract (T-717 part 3, docs/design/T-717.md section 4 and 13).
 * A subscription endpoint is a URL the worker later POSTs to, so it is checked against a host
 * allow-list when it is stored and again on every send. Endpoints are S2: never log one in full.
 */
import { z } from 'zod';
import { strict } from './common';

/** Push services the app delivers to. A host matches exactly, or is a subdomain of a suffix entry. */
export const PUSH_EXACT_HOSTS: readonly string[] = [
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
];
export const PUSH_HOST_SUFFIXES: readonly string[] = ['.push.apple.com', '.notify.windows.com'];

/** At most this many subscriptions a user keeps; subscribing past it evicts the oldest. */
export const MAX_PUSH_SUBSCRIPTIONS = 5;

/**
 * The parsed endpoint when it is acceptable to POST to, else null. The rules: https only, no
 * userinfo, no explicit port, a host on the allow-list (which also rules out IP literals,
 * localhost and internal names), and a bounded length.
 */
export function parsePushEndpoint(raw: string): URL | null {
  if (raw.length === 0 || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.username !== '' || url.password !== '' || url.port !== '') return null;
  const host = url.hostname.toLowerCase();
  const ok =
    PUSH_EXACT_HOSTS.includes(host) ||
    PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
  return ok ? url : null;
}

const B64URL = /^[A-Za-z0-9_-]+$/;

/** base64url without padding; `bytes` is the decoded length. */
function b64urlBytes(bytes: number) {
  const chars = Math.ceil((bytes * 4) / 3);
  return z.string().length(chars).regex(B64URL);
}

export const PushSubscribeBody = strict({
  endpoint: z
    .string()
    .max(2048)
    .refine((s) => parsePushEndpoint(s) !== null, {
      error: 'endpoint is not an accepted push service',
    }),
  keys: strict({
    /** The browser's P-256 public key: an uncompressed point, 65 bytes. */
    p256dh: b64urlBytes(65),
    /** The browser's 16-byte auth secret. */
    auth: b64urlBytes(16),
  }),
});
export type PushSubscribeInput = z.infer<typeof PushSubscribeBody>;

export const PushUnsubscribeBody = strict({
  endpoint: z.string().max(2048),
});

/**
 * Native push (T-934, docs/design/T-934.md sections 1 and 5). A phone registers its APNs or FCM
 * device token; the token is S2, so it is sealed and hashed server-side and never logged. The
 * pairing comes from the bearer token, never from the body. In prod only `production` is accepted
 * for APNs; the route checks that against its environment.
 */
export const NATIVE_PUSH_PROVIDERS = ['apns', 'fcm'] as const;
export type NativePushProvider = (typeof NATIVE_PUSH_PROVIDERS)[number];

export const NativePushRegisterBody = z.discriminatedUnion('provider', [
  strict({
    provider: z.literal('apns'),
    token: z.string().regex(/^[0-9a-fA-F]{64,200}$/),
    apnsEnv: z.enum(['sandbox', 'production']),
  }),
  strict({
    provider: z.literal('fcm'),
    token: z.string().regex(/^[A-Za-z0-9_:-]{100,4096}$/),
  }),
]);
export type NativePushRegisterInput = z.infer<typeof NativePushRegisterBody>;

/**
 * The route's body: a route body must be one object, so the union's rules are applied as a
 * refinement (apns needs `apnsEnv`, fcm refuses it, each token has its own shape). The service
 * parses the result again with the union to narrow it.
 */
export const NativePushRouteBody = strict({
  provider: z.enum(NATIVE_PUSH_PROVIDERS),
  token: z.string().min(64).max(4096),
  apnsEnv: z.enum(['sandbox', 'production']).optional(),
}).refine((b) => NativePushRegisterBody.safeParse(b).success, { error: 'Invalid push token' });

/**
 * The only hosts the workers may reach for notifications: web push services (above) and, for native
 * push, APNs, FCM and Google's token exchange for workload identity federation. Senders build their
 * URLs from these constants, never from data.
 */
export const NOTIFY_EGRESS_HOSTS: readonly string[] = [
  'api.push.apple.com',
  'api.sandbox.push.apple.com',
  'fcm.googleapis.com',
  'sts.googleapis.com',
  'iamcredentials.googleapis.com',
];

export const NativePushOk = strict({ ok: z.literal(true) });
export const NativePushStatus = strict({ available: z.boolean(), registered: z.boolean() });

export const PushSubscribed = strict({ id: z.uuid() });
export const PushUnsubscribed = strict({ removed: z.boolean() });

/**
 * Notification preferences (T-717 part 4, docs/design/T-717.md section 8). They are stored in
 * `user_settings.notification_prefs`, `quiet_hours` and `timezone` (all S1), which the delivery
 * pipeline (apps/workers/src/notify/prefs.ts) reads. A test in the workers package keeps the
 * defaults and the stored shape here in step with that reader.
 */
export const NOTIFICATION_KINDS = [
  'needs_you',
  'interview',
  'status_change',
  'digest',
  'export_ready',
  'billing_blocked',
  /** T-732 §6: approved applications wait on the user's computer. Counts only. */
  'ready_on_computer',
  /** T-963: new jobs matched your saved searches. A count only. */
  'new_matches',
  /** T-510 CO-21: a sign-in from a browser this account has not used before. Always on, urgent. */
  'new_sign_in',
  /**
   * T-959 D9: automatic sending on a hiring system was paused and the user's queued sends there
   * went back to one click. A count only. An account notice: it reports something we did.
   */
  'send_route_paused',
  /**
   * T-975 D5: a candidate's visibility to employers ends in 7 days or 1 day. The step only. An
   * account notice: it reports a setting that is about to change by itself.
   */
  'visibility_ending',
  /**
   * T-969 AC 7: an organisation the user applied to in the app is no longer verified. An account
   * notice: it is about who may open what the user sent.
   */
  'employer_unverified',
  /**
   * T-837 part 2e: an event the person registered for starts in a week, a day or an hour. Ids and
   * the kind only. Always on: cancelling the registration is what stops them.
   */
  'event_reminder',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
/** Account messages the user cannot turn off. */
export const ACCOUNT_NOTIFICATION_KINDS: readonly NotificationKind[] = [
  'export_ready',
  'billing_blocked',
  'new_sign_in',
  'send_route_paused',
  'visibility_ending',
  'employer_unverified',
  'event_reminder',
];
export const isAccountKind = (k: NotificationKind): boolean =>
  ACCOUNT_NOTIFICATION_KINDS.includes(k);

export const DEFAULT_NOTIFICATION_CHANNELS: Readonly<
  Record<NotificationKind, { readonly email: boolean; readonly push: boolean }>
> = {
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
export const DEFAULT_QUIET_HOURS = { enabled: true, start: '22:00', end: '07:00' } as const;
export const DEFAULT_DIGEST_HOUR = 8;
export const DEFAULT_NOTIFICATION_TIMEZONE = 'UTC';

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const QuietHoursBody = strict({ enabled: z.boolean(), start: HHMM, end: HHMM });
export type QuietHoursValue = z.infer<typeof QuietHoursBody>;

/** True for a name `Intl` accepts as an IANA zone (an offset such as "+02:00" is not one). */
export function isIanaTimezone(tz: string): boolean {
  if (tz.length === 0 || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const Timezone = z.string().refine(isIanaTimezone, { error: 'Not an IANA time zone' });

const KindName = z.enum(NOTIFICATION_KINDS);
const ChannelPair = { email: z.boolean(), push: z.boolean() };

/** What the Settings screen shows: one entry per kind, account kinds locked on. */
export const NotificationPrefsView = strict({
  kinds: z.array(strict({ kind: KindName, ...ChannelPair, locked: z.boolean() })),
  digestHour: z.int().min(0).max(23),
  quiet: QuietHoursBody,
  timezone: Timezone,
  /** False until a zone is saved, so the screen can default to the browser's zone. */
  timezoneSet: z.boolean(),
});
export type NotificationPrefsViewValue = z.infer<typeof NotificationPrefsView>;

/** The whole document is replaced on every save. Account kinds are not accepted. */
export const SetNotificationPrefsBody = strict({
  kinds: z
    .array(strict({ kind: KindName, ...ChannelPair }))
    .max(NOTIFICATION_KINDS.length)
    .refine((ks) => ks.every((k) => !isAccountKind(k.kind)), {
      error: 'Account messages cannot be turned off',
    })
    .refine((ks) => new Set(ks.map((k) => k.kind)).size === ks.length, {
      error: 'A kind appears twice',
    }),
  digestHour: z.int().min(0).max(23),
  quiet: QuietHoursBody,
  timezone: Timezone,
});
export type SetNotificationPrefsInput = z.infer<typeof SetNotificationPrefsBody>;

/** The VAPID application server key (public); null while push is not set up for this deployment. */
export const VapidKeyView = strict({ publicKey: z.string().max(256).nullable() });

const StoredFlags = z.object({ email: z.boolean(), push: z.boolean() }).partial().strict();
/** The stored shape (what the delivery pipeline parses). Unknown keys fail, and then defaults apply. */
export const StoredNotificationPrefs = z
  .object({
    kinds: z
      .object({
        needs_you: StoredFlags,
        interview: StoredFlags,
        status_change: StoredFlags,
        digest: StoredFlags,
        ready_on_computer: StoredFlags,
        new_matches: StoredFlags,
      })
      .partial()
      .strict()
      .default({}),
    digestHour: z.int().min(0).max(23).default(DEFAULT_DIGEST_HOUR),
  })
  .strict();

/**
 * Stored values to the effective ones, with the same fall-back rule as the delivery pipeline: an
 * invalid or missing value means the default, never "send everything".
 */
export function resolveNotificationPrefs(raw: {
  notificationPrefs: unknown;
  quietHours: unknown;
  timezone: string | null;
}): NotificationPrefsViewValue {
  const prefs = StoredNotificationPrefs.safeParse(raw.notificationPrefs ?? {});
  const quiet = QuietHoursBody.safeParse(raw.quietHours);
  const kinds = NOTIFICATION_KINDS.map((kind) => {
    const base = DEFAULT_NOTIFICATION_CHANNELS[kind];
    const locked = isAccountKind(kind);
    const own =
      prefs.success && !locked
        ? (prefs.data.kinds[kind as keyof typeof prefs.data.kinds] ?? {})
        : {};
    return { kind, email: own.email ?? base.email, push: own.push ?? base.push, locked };
  });
  return {
    kinds,
    digestHour: prefs.success ? prefs.data.digestHour : DEFAULT_DIGEST_HOUR,
    quiet: quiet.success ? quiet.data : { ...DEFAULT_QUIET_HOURS },
    timezone:
      raw.timezone !== null && isIanaTimezone(raw.timezone)
        ? raw.timezone
        : DEFAULT_NOTIFICATION_TIMEZONE,
    timezoneSet: raw.timezone !== null && isIanaTimezone(raw.timezone),
  };
}

/** The stored prefs document for a save (account kinds are never stored). */
export function storedNotificationPrefs(input: SetNotificationPrefsInput): {
  kinds: Record<string, { email: boolean; push: boolean }>;
  digestHour: number;
} {
  const kinds: Record<string, { email: boolean; push: boolean }> = {};
  for (const k of input.kinds) kinds[k.kind] = { email: k.email, push: k.push };
  return { kinds, digestHour: input.digestHour };
}
