/**
 * The phone's bearer transport for @autopilot/app-client (T-904 D2, T-910 section 5.1). It adds the
 * access token inside `fetch`, so no screen, header map or error ever holds it. A 401 for the token
 * still current triggers the one shared refresh and one retry; a 401 for a token that was already
 * replaced just retries with the new one. A refusal of the refresh itself signs the person out; a
 * 429, a 5xx or no network never does.
 */
import { MOBILE_STEP_UP_HEADER, type ClientOptions } from '@autopilot/contracts';
import {
  createGrantStore,
  type FailureReason,
  type StepUpGrant,
  type Transport,
} from '@autopilot/app-client';
import type { SessionConfig, SessionPorts } from './ports';
import type { RefreshResult, TokenKeeper } from './tokens';

export interface BearerTransport extends Transport {
  /** Wraps a mobile step-up grant (X-AP-Step-Up) for one call (T-901 section 2.1). */
  issueGrant(value: string): StepUpGrant;
}

/** A failure with no response: app-client maps it to `unavailable`, never to signed out. */
class TransientError extends Error {
  constructor() {
    super('try again shortly');
    this.name = 'TransientError';
  }
}

/** A call to a host other than the API's: refused before anything is sent. */
export class ForeignOriginError extends Error {
  constructor() {
    super('not the API origin');
    this.name = 'ForeignOriginError';
  }
}

function sameOrigin(url: string | URL | Request, apiOrigin: string): boolean {
  const raw = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
  try {
    return apiOrigin !== '' && new URL(raw).origin === apiOrigin;
  } catch {
    return false;
  }
}

const UNAUTHENTICATED = JSON.stringify({
  error: { code: 'unauthenticated', message: 'signed out', traceId: '0'.repeat(32) },
});

/** The caller's headers plus the bearer and, for one call, the step-up grant. */
function withToken(
  init: RequestInit | undefined,
  token: string,
  grant: string | undefined,
): RequestInit {
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((v, k) => {
    headers[k] = v;
  });
  headers.authorization = `Bearer ${token}`;
  if (grant !== undefined) headers[MOBILE_STEP_UP_HEADER] = grant;
  return { ...init, headers };
}

export function createBearerTransport(input: {
  readonly ports: SessionPorts;
  readonly config: SessionConfig;
  readonly keeper: TokenKeeper;
  readonly signedIn: () => boolean;
  /** The refresh was refused for good: the session wipes and signs out. */
  readonly onRefused: () => Promise<void>;
  /** The render's trace id, joined by every call (T-904 section 4.1). */
  readonly traceId?: () => string | undefined;
  /** T-936 D9: told about each failed call, with its contract id and trace id (the telemetry queue). */
  readonly onCallFailed?: Transport['onCallFailed'];
}): BearerTransport {
  const { ports, config, keeper } = input;
  const grants = createGrantStore<string>();

  const refused = async (result: RefreshResult): Promise<Response> => {
    if (result === 'definite') {
      await input.onRefused();
      return new Response(UNAUTHENTICATED, {
        status: 401,
        headers: { 'content-type': 'application/json' },
      });
    }
    throw new TransientError();
  };

  const sender =
    (grant: string | undefined) =>
    async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      // The token and grant go only to the API's own origin, never to a storage URL or redirect.
      if (!sameOrigin(url, config.apiOrigin)) throw new ForeignOriginError();
      const got = await keeper.bearer();
      if ('refused' in got) return refused(got.refused);
      const first = await ports.fetch(url, withToken(init, got.token, grant));
      if (first.status !== 401) return first;
      // Only the token that is still current needs a refresh; a replaced one just retries.
      if (keeper.current() === got.token) {
        const result = await keeper.refresh();
        if (result !== 'ok') return refused(result);
      }
      const now = keeper.current();
      if (now === null) return first;
      return ports.fetch(url, withToken(init, now, grant));
    };

  return {
    kind: 'bearer',
    preflight(): FailureReason | null {
      if (config.apiOrigin === '') return 'unavailable';
      return input.signedIn() ? null : 'signed_out';
    },
    options(grant?: StepUpGrant): Promise<ClientOptions> {
      // A grant from another transport throws here, before any request goes out.
      const value = grant === undefined ? undefined : grants.redeem(grant);
      return Promise.resolve({
        baseUrl: config.apiOrigin,
        fetch: sender(value),
        getAuth: () => ({}),
        validateResponses: config.validateResponses ?? false,
      });
    },
    randomBytes: (n) => ports.crypto.randomBytes(n),
    issueGrant: (value) => grants.issue(value),
    ...(input.traceId ? { traceId: input.traceId } : {}),
    ...(input.onCallFailed ? { onCallFailed: input.onCallFailed } : {}),
  };
}
