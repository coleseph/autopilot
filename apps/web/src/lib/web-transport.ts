/**
 * The cookie transport (T-904 D3): web's half of the shared client. It forwards the visitor's own
 * `__Host-ap_*` cookies and the CSRF token from `__Host-ap_csrf`, and nothing else. Cookies are web
 * code, so this lives here and the shared package never sees one.
 */
import { createGrantStore, type StepUpGrant, type Transport } from '@autopilot/app-client';
import { forwardedCookies } from './api-session.js';

export interface WebTransportDeps {
  readonly apiOrigin: string | undefined;
  /** Raw Cookie header of the incoming request. */
  readonly cookieHeader: string;
  readonly fetch?: typeof fetch;
  /** T-802: signs the visitor's address for the API; set by `serverDeps()`. */
  readonly sign?: (method: string, path: string) => Record<string, string>;
}

export interface WebTransportOptions {
  /** The current render's trace id, so every call in one render shares it (T-805). */
  readonly traceId?: () => string | undefined;
}

export function cookieValue(header: string, name: string): string | undefined {
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) {
      try {
        return decodeURIComponent(v.join('='));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export interface WebTransport extends Transport {
  /** A grant carrying the step-up cookie(s) the API set, for the one call it is passed to. */
  grant(stepUpCookie: string): StepUpGrant;
}

export function webTransport(
  deps: WebTransportDeps,
  options: WebTransportOptions = {},
): WebTransport {
  const grants = createGrantStore<string>();
  const cookieFor = (grant?: StepUpGrant): string =>
    [forwardedCookies(deps.cookieHeader), grant ? grants.redeem(grant) : '']
      .filter((c) => c !== '')
      .join('; ');
  return {
    kind: 'cookie',
    grant: (stepUpCookie) => grants.issue(stepUpCookie),
    preflight(grant) {
      if (deps.apiOrigin === undefined) return 'unavailable';
      try {
        return cookieFor(grant) === '' ? 'signed_out' : null;
      } catch {
        return 'unavailable'; // a grant this transport did not issue
      }
    },
    options(grant) {
      const cookie = cookieFor(grant);
      const csrf = cookieValue(deps.cookieHeader, '__Host-ap_csrf');
      return Promise.resolve({
        baseUrl: deps.apiOrigin ?? '',
        getAuth: () => ({ cookie, ...(csrf === undefined ? {} : { 'x-csrf-token': csrf }) }),
        ...(deps.sign ? { signRequest: deps.sign } : {}),
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
      });
    },
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
    ...(options.traceId ? { traceId: options.traceId } : {}),
  };
}
