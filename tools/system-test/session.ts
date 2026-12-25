/**
 * The signed-in user, as the web app's browser would be: the session and CSRF cookies from the dev
 * sign-in, and the generated API client sending them (plus the web Origin) to the API directly.
 *
 * T-810: `as` signs in as a named user. The API's dev sign-in reads the address from the file in
 * AUTH_DEV_USER_FILE at each authorization (local only), so the journey writes it first. Sign-ins
 * that name a user therefore run one at a time; what the users do afterwards can run at once.
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { AI_CONSENT_VERSION, createClient } from '../../packages/contracts/src/index.js';
import { absorb, cookieHeader, PORTS, signInThroughWeb } from '../dev/dev-stack.js';

export const API = `http://localhost:${String(PORTS.api)}`;
export const WEB = `http://localhost:${String(PORTS.web)}`;

export type Api = ReturnType<typeof createClient>;

export interface SignInOptions {
  /** The address to sign in as; needs `userFile`, the API's AUTH_DEV_USER_FILE. */
  readonly as?: string;
  readonly userFile?: string;
  /** The API origin the client calls (T-810 journey 7 has two API tasks). */
  readonly apiOrigin?: string;
  /**
   * T-924: the user answers the AI disclosure with "Allow AI" right after signing in, as onboarding
   * does at its consent step. Every journey needs it, because the workers refuse a model call for
   * a user who has not granted (needs-you `ai_consent_required`). Pass false to play a user who has
   * not answered, as the core journey's step 1 does so it can grant on its own.
   */
  readonly grantAi?: boolean;
}

/** The user's own "Allow AI" at the current disclosure version, through the real route. */
export async function grantAi(api: Api): Promise<void> {
  await api.aiConsent.put({
    body: { answer: 'granted', version: AI_CONSENT_VERSION, client: 'web' },
  });
}

let signingIn: Promise<unknown> = Promise.resolve();

/** T-805: the `traceparent` the next call of a client sends, set by `traced` and used once. */
const nextTraceparent = new WeakMap<object, string>();

/** The next call on `api` carries `traceparent`, so a step knows which trace id to look for. */
export function traced(api: Api, traceparent: string): Api {
  nextTraceparent.set(api, traceparent);
  return api;
}

/** A fresh W3C `traceparent` and its trace id. */
export function newTrace(): { readonly traceId: string; readonly traceparent: string } {
  const traceId = randomBytes(16).toString('hex');
  return { traceId, traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01` };
}

/** A client that sends `jar` as the browser would, and keeps what the API sets. */
export function clientFor(jar: Map<string, string>, apiOrigin = API): Api {
  const client: Api = createClient({
    baseUrl: apiOrigin,
    validateResponses: true,
    // Like the browser, keep cookies the API sets later (the step-up grant, a rotated CSRF token)
    // and send the current CSRF cookie back as the header, as the web app does.
    fetch: async (input, init) => {
      const csrf = jar.get('__Host-ap_csrf');
      const traceparent = nextTraceparent.get(client);
      nextTraceparent.delete(client);
      const res = await fetch(input, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string> | undefined),
          cookie: cookieHeader(jar),
          origin: WEB,
          ...(csrf === undefined ? {} : { 'x-csrf-token': csrf }),
          ...(traceparent === undefined ? {} : { traceparent }),
        },
      });
      absorb(jar, res);
      return res;
    },
  });
  return client;
}

export async function signIn(
  opts: SignInOptions = {},
): Promise<{ api: Api; jar: Map<string, string> }> {
  if (opts.as !== undefined && opts.userFile === undefined)
    throw new Error('signing in as a named user needs the API user file');
  // One named sign-in at a time: the file names whoever signs in next.
  const run = signingIn.then(async () => {
    if (opts.as !== undefined && opts.userFile !== undefined) writeFileSync(opts.userFile, opts.as);
    return signInThroughWeb(WEB);
  });
  signingIn = run.catch(() => undefined);
  const jar = await run;
  const api = clientFor(jar, opts.apiOrigin);
  if (opts.grantAi !== false) await grantAi(api);
  return { api, jar };
}
