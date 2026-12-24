/**
 * Server-side calls for the "Support access" page (T-512, docs/design/T-512.md section 3.2). Every
 * call goes through the API with the visitor's own `__Host-ap_*` cookies and the CSRF token from
 * `__Host-ap_csrf`; nothing here decides who may see what, the API does. Failures become a closed
 * set of reasons so the page never shows an API message or a trace id.
 */
import {
  authStepUpChallenge,
  authStepUpVerify,
  callRoute,
  supportActivity,
  supportGrantsCreate,
  supportGrantsList,
  supportGrantsRevoke,
  type SupportActivityItem,
  type SupportDuration,
  type SupportGrant,
  type SupportScope,
} from '@autopilot/contracts';
import { fail, ok, run, type FailureReason, type Outcome } from '@autopilot/app-client';
import { forwardedCookies } from './api-session.js';
import { cookieValue, webTransport } from './web-transport.js';

export interface SupportApiDeps {
  readonly apiOrigin: string | undefined;
  /** Raw Cookie header of the incoming request. */
  readonly cookieHeader: string;
  readonly fetch?: typeof fetch;
  /** T-802: signs the visitor's address for the API; set by `serverDeps()`. */
  readonly sign?: (method: string, path: string) => Record<string, string>;
  /** T-805: the render's trace id, so every call in one render shares a trace; set by `serverDeps()`. */
  readonly traceId?: () => string | undefined;
}

export type { FailureReason, Outcome };

export { cookieValue };

/** Runs typed API calls with the visitor's own cookies and CSRF token; shared by other pages' clients. */
export async function call<T>(
  deps: SupportApiDeps,
  fn: (opts: Parameters<typeof callRoute>[2]) => Promise<T>,
  extraCookies = '',
): Promise<Outcome<T>> {
  const transport = webTransport(deps, deps.traceId ? { traceId: deps.traceId } : {});
  return run(transport, fn, extraCookies === '' ? undefined : transport.grant(extraCookies));
}

export interface SupportPageData {
  readonly grants: readonly SupportGrant[];
  readonly activity: readonly SupportActivityItem[];
  readonly hasMore: boolean;
}

export async function loadSupportPage(deps: SupportApiDeps): Promise<Outcome<SupportPageData>> {
  return call(deps, async (opts) => {
    const [grants, activity] = await Promise.all([
      callRoute(supportGrantsList, undefined, opts),
      callRoute(supportActivity, { query: { limit: 50 } }, opts),
    ]);
    return {
      grants: grants.items,
      activity: activity.items,
      hasMore: activity.nextBefore !== null,
    };
  });
}

export interface CreateGrantInput {
  readonly scopes: readonly SupportScope[];
  readonly duration: SupportDuration;
  readonly ticketRef?: string;
}

export function createGrant(
  deps: SupportApiDeps,
  input: CreateGrantInput,
  stepUpCookie = '',
): Promise<Outcome<SupportGrant>> {
  return call(
    deps,
    (opts) =>
      callRoute(
        supportGrantsCreate,
        {
          body: {
            scopes: [...input.scopes],
            duration: input.duration,
            ...(input.ticketRef ? { ticketRef: input.ticketRef } : {}),
          },
        },
        opts,
      ),
    stepUpCookie,
  );
}

export function revokeGrant(deps: SupportApiDeps, grantId: string): Promise<Outcome<SupportGrant>> {
  return call(deps, (opts) => callRoute(supportGrantsRevoke, { params: { grantId } }, opts));
}

export function startStepUp(deps: SupportApiDeps): Promise<Outcome<{ challengeId: string }>> {
  return call(deps, (opts) => callRoute(authStepUpChallenge, undefined, opts));
}

/**
 * Verifies the code and returns the API's step-up cookie(s) so the caller can set them on the
 * browser and use them for the next call. callRoute hides headers, so this one call uses fetch.
 */
export async function verifyStepUp(
  deps: SupportApiDeps,
  challengeId: string,
  code: string,
): Promise<Outcome<{ setCookies: string[]; cookieHeader: string }>> {
  if (deps.apiOrigin === undefined) return fail('unavailable');
  const own = forwardedCookies(deps.cookieHeader);
  if (own === '') return fail('signed_out');
  const csrf = cookieValue(deps.cookieHeader, '__Host-ap_csrf');
  try {
    const res = await (deps.fetch ?? fetch)(`${deps.apiOrigin}${authStepUpVerify.path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        cookie: own,
        ...(csrf === undefined ? {} : { 'x-csrf-token': csrf }),
      },
      body: JSON.stringify({ challengeId, code }),
    });
    if (res.status === 401) return fail('signed_out');
    if (!res.ok) return fail(res.status === 400 || res.status === 403 ? 'invalid' : 'unavailable');
    const setCookies = res.headers.getSetCookie();
    const cookieHeader = setCookies
      .map((c) => c.split(';')[0] ?? '')
      .filter((c) => c.startsWith('__Host-ap_'))
      .join('; ');
    return ok({ setCookies, cookieHeader });
  } catch {
    return fail('unavailable');
  }
}
