/**
 * Session lookup through the API (T-103, T-110). The browser holds only HttpOnly cookies set by the
 * API; this server-side code forwards the session cookies to `GET /v1/auth/me` and never reads or
 * decodes a token itself. Any failure (no cookie, 401, API down, bad response) means "no session",
 * so the guard fails closed.
 */
import { ApiError, authMe, callRoute } from '@autopilot/contracts';

export interface Session {
  readonly userId: string;
  /** A Google identity is waiting for the user to confirm the link; the app stays locked until then. */
  readonly linkPending: boolean;
  /** The profile first name for the account label, when the provider has one. */
  readonly displayName?: string;
}

export interface ApiSessionDeps {
  /** Server-side origin of the API, e.g. http://api.internal:3001. Unset means no session source. */
  readonly apiOrigin: string | undefined;
  readonly cookieHeader: string;
  readonly fetch?: typeof fetch;
}

/** Only the app's own cookies are forwarded, not whatever else the browser sent. */
export function forwardedCookies(header: string): string {
  return header
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p.startsWith('__Host-ap_'))
    .join('; ');
}

export async function fetchSession(deps: ApiSessionDeps): Promise<Session | null> {
  const cookie = forwardedCookies(deps.cookieHeader);
  if (deps.apiOrigin === undefined || cookie === '') return null;
  try {
    const me = await callRoute(authMe, undefined, {
      baseUrl: deps.apiOrigin,
      getAuth: () => ({ cookie }),
      validateResponses: true,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
    });
    return me.audience === 'web'
      ? {
          userId: me.userId,
          linkPending: me.linkPending,
          ...(me.displayName === undefined ? {} : { displayName: me.displayName }),
        }
      : null;
  } catch (err) {
    // 401 is the normal "signed out"; anything else is an outage. Neither grants access.
    if (!(err instanceof ApiError)) return null;
    return null;
  }
}
