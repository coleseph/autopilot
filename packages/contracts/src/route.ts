import type { z } from 'zod';

/** `mobile` is the native app (T-901, ADR-0029): its own token audience, never a web session. */
export type CandidateAudience = 'web' | 'extension' | 'mobile';
/**
 * `employer` is the employer app (T-965, ADR-0035): its own origin, identity, database role and API
 * process. A route serves either candidate audiences or `employer`, never both (defineContract).
 */
export type EmployerAudience = 'employer';
export type Audience = CandidateAudience | EmployerAudience;
export const EMPLOYER_AUDIENCE = 'employer' satisfies EmployerAudience;
/** Employer organisation roles (T-965 D7), most to least privileged. */
export const ORG_ROLES = ['owner', 'recruiter', 'viewer'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];
/** Employer organisation kinds (T-835 3.1): who an organisation is, chosen when it is made. */
export const ORG_KINDS = ['employer', 'school', 'student_org'] as const;
export type OrgKind = (typeof ORG_KINDS)[number];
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
  | 'company_pages'
  // T-961 D11: search and role reads, per user; fails open to the local share like other reads.
  | 'job_search'
  // T-957: the paired browser's send steps, per user.
  | 'extension_send'
  // T-863 D9: visitors without an account, per address. `start` reads and saves facts, `start_message`
  // is for messages, `start_clear` keeps "Clear everything" working when `start` is used up.
  | 'start'
  | 'start_message'
  | 'start_clear'
  // T-965 D12: employer organisation creation (per user), invitations (per organisation) and
  // employer sign-in or invitation accept (per user or address).
  | 'employer_org'
  | 'employer_invite'
  | 'employer_auth'
  // T-968: job and form saves (fails open to the local share) and publish, close or reopen (fails
  // closed), per employer user. The per-organisation publish cap is counted in the database.
  | 'employer_job_save'
  | 'employer_publish'
  | 'none';
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Every route declares one; there is no default (T-108 section 2). */
export type AuthPolicy =
  | { kind: 'public' }
  | { kind: 'authenticated'; audiences: CandidateAudience[] }
  | { kind: 'owner'; audiences: CandidateAudience[]; resource: ResourceKind; idParam: string }
  | { kind: 'system'; reason: string }
  // T-863 D9: a visitor without an account. The handler gets the visitor (`ctx.guest`), and never a
  // user, a user's transaction or the other cookies, also when the caller is signed in.
  | { kind: 'guest' }
  // T-965 D2: employer routes. `employer_authenticated` is for the few routes with no organisation
  // yet (sign-in, create an organisation, accept an invitation); every other employer route names
  // the organisation roles it admits.
  | { kind: 'employer_authenticated'; audiences: [EmployerAudience] }
  | { kind: 'org_member'; audiences: [EmployerAudience]; roles: OrgRole[] };

const CANDIDATE_AUDIENCES: readonly string[] = ['web', 'extension', 'mobile'];
const CANDIDATE_KINDS: readonly string[] = ['authenticated', 'owner'];
const EMPLOYER_KINDS: readonly string[] = ['employer_authenticated', 'org_member'];

/** Which side of the wall a policy is on: `null` for public, system and guest routes, which have no audience. */
export function policySide(policy: AuthPolicy): 'candidate' | 'employer' | null {
  if (CANDIDATE_KINDS.includes(policy.kind)) return 'candidate';
  if (EMPLOYER_KINDS.includes(policy.kind)) return 'employer';
  return null;
}

/**
 * Refuses a policy that mixes the two sides (T-965 D2, AC 2). The types already forbid it; this
 * also catches a cast or a policy built at run time. A candidate kind lists only candidate
 * audiences, an employer kind lists exactly `employer`, and an org_member policy names at least one
 * known role.
 */
export function assertSingleAudience(id: string, policy: AuthPolicy): void {
  const audiences = (policy as { audiences?: unknown }).audiences;
  const side = policySide(policy);
  if (side === null) {
    if (audiences !== undefined)
      throw new Error(`${id}: a ${policy.kind} route takes no audiences`);
    return;
  }
  if (!Array.isArray(audiences) || audiences.length === 0)
    throw new Error(`${id}: a signed-in route lists its audiences`);
  const list = audiences as unknown[];
  if (side === 'candidate' && !list.every((a) => CANDIDATE_AUDIENCES.includes(a as string)))
    throw new Error(`${id}: a candidate route may list only candidate audiences`);
  if (side === 'employer' && !(list.length === 1 && list[0] === EMPLOYER_AUDIENCE))
    throw new Error(`${id}: an employer route lists the employer audience and nothing else`);
  if (policy.kind === 'org_member') {
    const roles = (policy as { roles?: unknown }).roles;
    if (
      !Array.isArray(roles) ||
      roles.length === 0 ||
      !roles.every((r) => (ORG_ROLES as readonly unknown[]).includes(r))
    )
      throw new Error(`${id}: an org_member route names at least one organisation role`);
  }
}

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

/** Rate classes that a guest route must use, and that no other route may (T-863 D9). */
export const GUEST_RATE_CLASSES: readonly (RateClass | undefined)[] = [
  'start',
  'start_message',
  'start_clear',
];
/** Every guest route lives here. */
export const GUEST_PATH = '/v1/start';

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
  /**
   * Employer routes only (T-966 D6): the router calls `requireVerifiedOrg` in the request's own
   * transaction before the handler, so an unverified or lapsed organisation gets 403
   * `org_unverified`. Every route that publishes, receives or invites candidates sets it; the
   * employer router refuses at registration an `org_member` route that does not state it (true or
   * false: default-deny, so a later route cannot skip the choice), and refuses `false` on a path
   * of REACHES_CANDIDATES_PATH.
   */
  requiresVerifiedOrg?: boolean;
  /**
   * Employer routes only (T-835 3.1): the kinds of organisation that may call the route. The router
   * reads the organisation's kind in the request's own transaction, beside the verified check, and
   * answers 403 for another kind without saying why. A route of REACHES_CANDIDATES_PATH must state
   * it, so a school or student organisation can never post a job, receive an application or search
   * for people by leaving the field out.
   */
  requiresOrgKind?: readonly OrgKind[];
}

/** Keeps the literal types of a contract, and refuses one whose policy mixes audiences (T-965). */
export function defineContract<const C extends RouteContract>(contract: C): C {
  assertSingleAudience(contract.id, contract.auth);
  return contract;
}

export const DEFAULT_BODY_LIMIT_BYTES = 64 * 1024;
export const MAX_BODY_LIMIT_BYTES = 1024 * 1024;
export const PUBLIC_PATH_ALLOWLIST = [
  '/healthz',
  '/readyz',
  '/openapi.json',
  // T-890: public keys only, so anyone may check a device token.
  '/.well-known/jwks.json',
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
