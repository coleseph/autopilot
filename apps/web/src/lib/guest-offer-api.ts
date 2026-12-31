/**
 * What this browser said before signing in, and the person's answer to it (T-869). The API ties the
 * two together; here the cookies only pass through, and the API's own changes to them come back.
 */
import {
  callRoute,
  guestOfferClaim,
  guestOfferDiscard,
  guestOfferGet,
  START_NOTICE,
  startFacts,
  type ClaimAnswer,
  type ClaimInput,
  type GuestOffer,
} from '@autopilot/contracts';
import { call, cookieValue, type Outcome, type SupportApiDeps } from './support-api.js';

export type KeepFailure = 'changed' | 'title' | 'limit' | 'busy' | 'unavailable';
const CONFLICT: Readonly<Record<string, KeepFailure>> = {
  offer_changed: 'changed',
  needs_title: 'title',
  profile_limit: 'limit',
  start_busy: 'busy',
};

/** An answer, and the cookies that go with it: every write moves or clears the start cookie. */
export type Kept<T> =
  | { readonly ok: true; readonly value: T; readonly setCookies: readonly string[] }
  | { readonly ok: false; readonly why: KeepFailure };

/** Whether the browser has a start cookie. Without one nothing is asked. */
export const hasStart = (deps: SupportApiDeps): boolean =>
  (cookieValue(deps.cookieHeader, '__Host-ap_start') ?? '') !== '';

async function changing<T>(
  deps: SupportApiDeps,
  fn: Parameters<typeof call<T>>[1],
): Promise<Kept<T>> {
  let setCookies: string[] = [];
  let why: KeepFailure = 'unavailable';
  const send = deps.fetch ?? fetch;
  const watched: typeof fetch = async (input, init) => {
    const res = await send(input, init);
    setCookies = res.headers.getSetCookie();
    if (res.status === 409) {
      const body = (await res.clone().json()) as { error?: { details?: { code?: string }[] } };
      why = CONFLICT[body.error?.details?.[0]?.code ?? ''] ?? 'unavailable';
    }
    return res;
  };
  const res: Outcome<T> = await call({ ...deps, fetch: watched }, fn);
  return res.ok ? { ok: true, value: res.value, setCookies } : { ok: false, why };
}

export async function loadOffer(deps: SupportApiDeps): Promise<Outcome<GuestOffer | null>> {
  if (!hasStart(deps)) return { ok: true, value: null };
  const res = await call(deps, (opts) => callRoute(guestOfferGet, undefined, opts));
  return res.ok ? { ok: true, value: res.value.offer } : res;
}

export const claimOffer = (deps: SupportApiDeps, input: ClaimInput): Promise<Kept<ClaimAnswer>> =>
  changing(deps, (opts) => callRoute(guestOfferClaim, { body: input }, opts));

export const discardOffer = (deps: SupportApiDeps): Promise<Kept<unknown>> =>
  changing(deps, (opts) => callRoute(guestOfferDiscard, undefined, opts));

/** The start page's own route: there is one way to change what was said (T-869 D2). */
export const sayTitle = (deps: SupportApiDeps, titleId: string): Promise<Kept<unknown>> =>
  changing(deps, (opts) =>
    callRoute(
      startFacts,
      { body: { noticeVersion: START_NOTICE.version, set: { titles: [titleId] } } },
      opts,
    ),
  );
