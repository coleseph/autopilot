import type { z } from 'zod';

/** `mobile` is the native app (T-901, ADR-0029): its own token audience, never a web session. */
export type Audience = 'web' | 'extension' | 'mobile';
export type ResourceKind = string;
export type RateClass =
  | 'default'
  | 'auth'
  | 'session'
  | 'upload'
  | 'llm'
  | 'optout'
  | 'render'
  | 'report'
  | 'csp'
  | 'client_events'
  | 'none';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Every route declares one; there is no default (T-108 section 2). */
export type AuthPolicy =
  | { kind: 'public' }
  | { kind: 'authenticated'; audiences: Audience[] }
  | { kind: 'owner'; audiences: Audience[]; resource: ResourceKind; idParam: string }
  | { kind: 'system'; reason: string };

/**
 * Opens one route to the phone app (T-906): the route's own web policy plus `mobile`. Used route by
 * route, so each opened route says so on its own `auth:` line; the set must equal the routes the
 * parity file marks for mobile (apps/api/test/mobile-routes.test.ts). Refuses a policy that does
 * not already allow web, or already allows mobile, so it can only ever add mobile beside web.
 */
export function withMobile(policy: AuthPolicy): AuthPolicy {
  if (policy.kind !== 'authenticated' && policy.kind !== 'owner')
    throw new Error('withMobile: only signed-in policies can add mobile');
  if (!policy.audiences.includes('web') || policy.audiences.includes('mobile'))
    throw new Error('withMobile: the policy must allow web and not yet mobile');
  return { ...policy, audiences: [...policy.audiences, 'mobile'] };
}

export interface RouteContract {
  id: string;
  method: HttpMethod;
  path: string;
  params?: z.ZodObject;
  query?: z.ZodObject;
  body?: z.ZodObject;
  response: z.ZodType;
  auth: AuthPolicy;
  stepUp?: boolean;
  rateLimit?: RateClass;
  bodyLimitBytes?: number;
  /**
   * The handler calls third-party services (S3, scanners, models). It then runs after the ownership
   * transaction has closed and receives `tx: null`: no I/O inside a database transaction (T-102).
   */
  externalIo?: boolean;
}

/** Identity helper that keeps the literal types of a contract. */
export function defineContract<const C extends RouteContract>(contract: C): C {
  return contract;
}

export const DEFAULT_BODY_LIMIT_BYTES = 64 * 1024;
export const MAX_BODY_LIMIT_BYTES = 1024 * 1024;
export const PUBLIC_PATH_ALLOWLIST = [
  '/healthz',
  '/readyz',
  '/openapi.json',
  '/v1/auth/*',
  '/v1/webhooks/gmail',
  // T-926: the phone's Gmail connect, server to server from the web hand-off (each guarded by its own secret).
  '/v1/inbox/gmail/flow',
  '/v1/inbox/gmail/callback/stash',
  '/v1/optout',
  '/v1/notify/unsubscribe',
  '/v1/webhooks/stripe',
  '/v1/internal/auto-attempt/*',
  // T-804: browsers post CSP violation reports here without a session.
  '/v1/csp-report',
] as const;

/**
 * Public paths whose callers authenticate with their own bearer token (Google's Pub/Sub OIDC
 * token). The session resolver skips them and the handler receives the raw Authorization header;
 * no other route ever sees it.
 */
export const EXTERNAL_BEARER_PATHS = [
  '/v1/webhooks/gmail',
  // The Auto runner's one-time attempt token (T-409): `Authorization: Attempt <token>`.
  '/v1/internal/auto-attempt/bundle',
  '/v1/internal/auto-attempt/submit-intent',
  '/v1/internal/auto-attempt/result',
] as const;

/**
 * Public paths whose callers sign the exact request bytes (Stripe, T-508). The body is not parsed:
 * the handler receives the raw bytes and the named signature header, and verifies them itself.
 */
export const RAW_BODY_PATHS = { '/v1/webhooks/stripe': 'stripe-signature' } as const;

/**
 * Public paths whose body is a browser report, not a client's JSON (T-804). Browsers send CSP
 * reports as `application/csp-report` (report-uri) or `application/reports+json` (report-to), so
 * these paths take those types as well as JSON. The body is read raw and never trusted: the
 * handler keeps a few closed fields from it and drops the rest.
 */
export const REPORT_BODY_PATHS = {
  '/v1/csp-report': ['application/json', 'application/csp-report', 'application/reports+json'],
} as const;
