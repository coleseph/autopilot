/** Shared authentication constants and schemas (T-103). */
import { z } from 'zod';

/** A step-up grant, and the sign-in it rests on, is fresh for this long (T-103 section 1). */
export const STEP_UP_MAX_AGE_S = 300;
/** Web sessions: idle and absolute limits (T-103 S2). */
export const SESSION_IDLE_S = 12 * 60 * 60;
export const SESSION_ABSOLUTE_S = 30 * 24 * 60 * 60;
/** Extension tokens (T-103 S2, TM-EXT-03). */
export const EXTENSION_ACCESS_TTL_S = 15 * 60;
export const EXTENSION_REFRESH_IDLE_S = 7 * 24 * 60 * 60;
export const EXTENSION_REFRESH_ABSOLUTE_S = 30 * 24 * 60 * 60;
export const EXTENSION_PAIRING_CODE_TTL_S = 60;
/** Mobile app tokens (T-901 T1, T2; docs/design/T-901.md). */
export const MOBILE_ACCESS_TTL_S = 15 * 60;
export const MOBILE_REFRESH_IDLE_S = 30 * 24 * 60 * 60;
export const MOBILE_REFRESH_ABSOLUTE_S = 180 * 24 * 60 * 60;
export const MOBILE_PAIRING_CODE_TTL_S = 60;
/** A mobile pairing needs a sign-in no older than this (T-901 section 2.2). */
export const MOBILE_PAIRING_MAX_AUTH_AGE_S = 300;
/** A refresh proof's `iat` must be within this many seconds of the server clock (T-901 T2b). */
export const MOBILE_PROOF_MAX_SKEW_S = 60;
/** The header that carries the refresh proof (a DPoP-style compact JWS, RFC 9449). */
export const MOBILE_PROOF_HEADER = 'dpop';
/** The only paths whose handler receives that header (T-901 T2b); every other route never sees it. */
export const MOBILE_PROOF_PATHS = ['/v1/auth/mobile/refresh'] as const;
/** Mobile step-up through the system browser (T-901 section 2.1). */
export const MOBILE_STEP_UP_TICKET_TTL_S = 120;
export const MOBILE_STEP_UP_CODE_TTL_S = 60;
/** The header a mobile request carries its step-up grant in; the grant lasts STEP_UP_MAX_AGE_S. */
export const MOBILE_STEP_UP_HEADER = 'x-ap-step-up';

const b64u = (len: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${String(len)}}$`));

/**
 * The public half of the phone's non-exportable P-256 key (T-901 T2b). Strict: a private `d`, or
 * any member other than these four, is refused, so a client can never hand us its private key.
 */
export const DevicePublicJwk = z.strictObject({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: b64u(43),
  y: b64u(43),
});
export type DevicePublicJwk = z.infer<typeof DevicePublicJwk>;

/**
 * Route contract ids that require fresh MFA (T-103 S3, AB-15). The contract test
 * fails if any listed id lacks `stepUp: true` or allows an audience other than web, or web and
 * mobile (T-906; the app proves step-up with a T-901 grant, the extension never can). Items that
 * add a sensitive route append its id here in the same PR.
 */
export const STEP_UP_ROUTE_IDS = [
  'auth.sessions_revoke_others',
  'auth.extension_pair',
  'auth.link_confirm',
  'auth.mobile_step_up_complete',
] as const;

export const StepUpMethod = z.enum(['passkey', 'totp']);
export type StepUpMethod = z.infer<typeof StepUpMethod>;

export const AuthMethod = z.enum(['passkey', 'magic_auth', 'google', 'other']);
export type AuthMethod = z.infer<typeof AuthMethod>;

export const SessionSummary = z.object({
  id: z.string(),
  current: z.boolean(),
  createdAt: z.iso.datetime(),
  lastActiveAt: z.iso.datetime(),
  authMethod: AuthMethod,
  /** Coarse label from the user agent, such as "Chrome on macOS". */
  device: z.string(),
  /** /24 (IPv4) or /48 (IPv6) prefix only (S2). */
  ipPrefix: z.string(),
});
export type SessionSummary = z.infer<typeof SessionSummary>;

/** What a paired device is: the browser extension or a phone running the app (T-901 part 3). */
export const DeviceKind = z.enum(['extension', 'phone']);
export type DeviceKind = z.infer<typeof DeviceKind>;

/** The phone's operating system, sent once at pairing so the device list can say what it is (T-931). */
export const MobilePlatform = z.enum(['ios', 'android']);
export type MobilePlatform = z.infer<typeof MobilePlatform>;

export const DeviceSummary = z.object({
  pairingId: z.uuid(),
  kind: DeviceKind,
  /** Set for a phone paired with a build that sends it; null for an extension or an older phone; absent in older answers. */
  platform: MobilePlatform.nullable().optional(),
  deviceLabel: z.string(),
  pairedAt: z.iso.datetime(),
  lastRefreshAt: z.iso.datetime(),
});
export type DeviceSummary = z.infer<typeof DeviceSummary>;

export const ExtensionTokenPair = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number().int(),
});
export type ExtensionTokenPair = z.infer<typeof ExtensionTokenPair>;
