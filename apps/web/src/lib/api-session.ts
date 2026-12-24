/**
 * Session lookup through the API (T-103, T-110). The browser holds only HttpOnly cookies set by the
 * API; this server-side code forwards the session cookies to `GET /v1/auth/me` and never reads or
 * decodes a token itself. No cookie, a 401 or any other refusal, and a malformed answer mean "no
 * session", so the guard fails closed. A rate limit (429), an outage (5xx) or a network failure is
 * not a statement about the session: it throws `SessionUnavailableError`, so the page shows a retry
 * state and neither redirects a signed-in person to sign-in (T-801) nor grants access.
 */
import { newTraceparent } from '@autopilot/app-client';
import { ApiError, authMe, callRoute } from '@autopilot/contracts';

/** The lookup could not be answered (rate limited, API down): retry, do not sign the person out. */
export class SessionUnavailableError extends Error {
  constructor(readonly reason: 'rate_limited' | 'unavailable') {
    super(`session lookup unavailable: ${reason}`);
    this.name = 'SessionUnavailableError';
  }
}

export interface Session {
  readonly userId: string;
  /** A Google identity is waiting for the user to confirm the link; the app stays locked until then. */
  readonly linkPending: boolean;
  /** The profile first name for the account label, when the provider has one. */
  readonly displayName?: string;
  /** AI consent (T-924): the person has no answer for the current disclosure, so Today asks once. */
  readonly aiAsk: boolean;
  /** A grant at the current version; AI features read this and otherwise show "Turn on AI". */
  readonly aiAllowed: boolean;
}

export interface ApiSessionDeps {
  /** Server-side origin of the API, e.g. http://api.internal:3001. Unset means no session source. */
  readonly apiOrigin: string | undefined;
  readonly cookieHeader: string;
  readonly fetch?: typeof fetch;
  readonly sign?: (method: string, path: string) => Record<string, string>;
  /** T-805: the render's trace id, so this lookup joins the render's trace. */
  readonly traceId?: () => string | undefined;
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
  // The client treats a 503 answer as a body, not an error, so the status is read from the response.
  const send = deps.fetch ?? fetch;
  let status: number | undefined;
  const tracked: typeof fetch = async (input, init) => {
    const res = await send(input, init);
    status = res.status;
    return res;
  };
  try {
    const me = await callRoute(authMe, undefined, {
      baseUrl: deps.apiOrigin,
      getAuth: () => ({
        cookie,
        traceparent: newTraceparent(
          (n) => crypto.getRandomValues(new Uint8Array(n)),
          deps.traceId?.(),
        ),
      }),
      ...(deps.sign ? { signRequest: deps.sign } : {}),
      validateResponses: true,
      fetch: tracked,
    });
    return me.audience === 'web'
      ? {
          userId: me.userId,
          linkPending: me.linkPending,
          aiAsk: me.aiConsent.ask,
          aiAllowed: me.aiAllowed,
          ...(me.displayName === undefined ? {} : { displayName: me.displayName }),
        }
      : null;
  } catch (err) {
    const code = err instanceof ApiError ? err.status : status;
    if (code === 429) throw new SessionUnavailableError('rate_limited');
    if (code !== undefined && code >= 500) throw new SessionUnavailableError('unavailable');
    // 401 is the normal "signed out"; no other refusal and no malformed answer grants access.
    if (err instanceof ApiError || isSchemaError(err)) return null;
    // No answer at all (network failure, a body that is not JSON): an outage, so retry.
    throw new SessionUnavailableError('unavailable');
  }
}

function isSchemaError(err: unknown): boolean {
  return err instanceof Error && Array.isArray((err as { issues?: unknown }).issues);
}
