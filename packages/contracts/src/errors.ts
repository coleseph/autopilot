import { z } from 'zod';
import { MobilePlatform } from './auth';

export const ERROR_CODES = [
  'invalid_request',
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  'payload_too_large',
  'rate_limited',
  'step_up_required',
  'unsupported_media_type',
  'method_not_allowed',
  'internal',
  'unavailable',
  /** The browser extension is older than the server's minimum version (T-510 CO-8). */
  'upgrade_required',
  /**
   * The account is in its deletion grace period (T-210 section 3.1): only the routes on
   * PENDING_DELETION_ROUTE_IDS answer. Carries no detail.
   */
  'pending_deletion',
  /** An employer organisation that is not verified (or whose verification lapsed) reached a gated route (T-966 D6). */
  'org_unverified',
] as const;
export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCode>;

/**
 * Zod issue summary: path and code only, never the input value (T-108 section 4). `span` (T-708)
 * is where in the offending text the problem starts and ends, as character offsets: the text itself
 * is never echoed.
 */
export const FieldIssue = z.object({
  path: z.string(),
  code: z.string(),
  span: z
    .object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() })
    .optional(),
});
export type FieldIssue = z.infer<typeof FieldIssue>;

export const ErrorBody = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    traceId: z.string(),
    details: z.array(FieldIssue).optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBody>;

/** Throw from services to return a specific API error; everything else becomes 500 `internal`. */
export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: FieldIssue[],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const STATUS_BY_CODE: Record<ErrorCode, number> = {
  invalid_request: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  step_up_required: 403,
  unsupported_media_type: 415,
  method_not_allowed: 405,
  internal: 500,
  unavailable: 503,
  upgrade_required: 426,
  pending_deletion: 403,
  org_unverified: 403,
};

/**
 * Header the browser extension sends on every API call: its own manifest version (T-510 CO-8).
 * The server refuses extension calls below the minimum version an operator set during an
 * incident. It is the extension's claim, so it retires store builds; it does not stop a forged
 * client (pairing revocation does that).
 */
export const EXTENSION_VERSION_HEADER = 'x-autopilot-extension-version';
/** Dotted integers, as Chrome allows in a manifest version. */
export const EXTENSION_VERSION_RE = /^\d{1,5}(?:\.\d{1,5}){0,3}$/;

/** Compares dotted-integer versions: negative, zero or positive. Missing parts count as 0. */
export function compareExtensionVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 4; i += 1) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/**
 * True when `current` is below `minimum`, by the same grammar the minimum-version switches accept
 * (EXTENSION_VERSION_RE, written by `ops:switch`). Either one unreadable gives false: the phone
 * never locks itself out on a value it cannot read, and the server's 426 stays the real gate (T-914).
 */
export function isBelowMinimum(current: string, minimum: string | null): boolean {
  if (minimum === null) return false;
  if (!EXTENSION_VERSION_RE.test(current) || !EXTENSION_VERSION_RE.test(minimum)) return false;
  return compareExtensionVersions(current, minimum) < 0;
}

/**
 * Headers the phone app sends on every API call: its own build version and its platform (T-914).
 * The server refuses a phone build below the minimum an operator set for that platform
 * (`mobile.min_version.<platform>`), with 426 `upgrade_required`. Like the extension's, this is the
 * client's claim: it retires store builds, it does not stop a forged client (pairing revocation does).
 */
export const MOBILE_VERSION_HEADER = 'x-autopilot-app-version';
export const MOBILE_PLATFORM_HEADER = 'x-autopilot-app-platform';
export function isMobilePlatform(v: unknown): v is MobilePlatform {
  return MobilePlatform.safeParse(v).success;
}

/**
 * Every `code` a warn-level security event may log (T-805 follow-up): the API error codes plus the
 * denials that never reach a client as their own code. A closed set, so the logger can keep the
 * field without trusting free text.
 */
export const SECURITY_EVENT_CODES = [
  ...ERROR_CODES,
  'ownership_denied',
  'subject_mismatch',
  'client_assertion_rejected',
] as const;
export type SecurityEventCode = (typeof SECURITY_EVENT_CODES)[number];
