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

/**
 * Route contract ids that require fresh MFA (T-103 S3, AB-15). The contract test
 * fails if any listed id lacks `stepUp: true` or allows a non-web audience. Items that
 * add a sensitive route append its id here in the same PR.
 */
export const STEP_UP_ROUTE_IDS = [
  'auth.sessions_revoke_others',
  'auth.extension_pair',
  'auth.link_confirm',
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

export const DeviceSummary = z.object({
  pairingId: z.uuid(),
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
