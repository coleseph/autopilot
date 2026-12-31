/**
 * The landing page chat's calls to the API (T-867). A visitor has no session, only the cookie that the
 * API issued for their start (`__Host-ap_start`), so this does not use the cookie transport, which
 * refuses a request with no session. It forwards that one cookie and the signed client address
 * (T-802), and hands back the cookies that the API set so that an action can pass them to the browser.
 */
import type { StartAnswer } from '@autopilot/contracts';
import { changeFacts, clearStart, loadStart, sendMessage } from '@autopilot/app-client/start';
import {
  fail,
  ok,
  reasonOf,
  type Call,
  type FailureReason,
  type Outcome,
} from '@autopilot/app-client';
import type { StartFactsInput, StartMessageInput } from '@autopilot/contracts';
import { cookieValue } from './web-transport.js';

export const START_COOKIE = '__Host-ap_start';

export interface StartDeps {
  readonly apiOrigin: string | undefined;
  /** Raw Cookie header of the incoming request. */
  readonly cookieHeader: string;
  readonly fetch?: typeof fetch;
  readonly sign?: (method: string, path: string) => Record<string, string>;
}

export interface StartResult {
  readonly outcome: Outcome<StartAnswer>;
  /** The `Set-Cookie` lines of the API's answer, for the browser. */
  readonly setCookies: readonly string[];
}

/** Runs one call with the visitor's start cookie, keeping the cookies the API sets. */
async function guestCall(
  deps: StartDeps,
  fn: (call: Call) => Promise<Outcome<StartAnswer>>,
): Promise<StartResult> {
  const setCookies: string[] = [];
  const base = deps.fetch ?? fetch;
  const capture: typeof fetch = async (input, init) => {
    const res = await base(input, init);
    setCookies.push(...res.headers.getSetCookie());
    return res;
  };
  const token = cookieValue(deps.cookieHeader, START_COOKIE);
  const call: Call = async (run) => {
    if (deps.apiOrigin === undefined) return fail('unavailable');
    try {
      return ok(
        await run({
          baseUrl: deps.apiOrigin,
          fetch: capture,
          getAuth: () => (token === undefined ? {} : { cookie: `${START_COOKIE}=${token}` }),
          ...(deps.sign ? { signRequest: deps.sign } : {}),
        }),
      );
    } catch (err) {
      return fail(reasonOf(err));
    }
  };
  return { outcome: await fn(call), setCookies };
}

export const getStart = (deps: StartDeps) => guestCall(deps, (c) => loadStart(c));
export const putFacts = (deps: StartDeps, body: StartFactsInput) =>
  guestCall(deps, (c) => changeFacts(c, body));
export const postMessage = (deps: StartDeps, body: StartMessageInput) =>
  guestCall(deps, (c) => sendMessage(c, body));
export const deleteStart = (deps: StartDeps) => guestCall(deps, (c) => clearStart(c));

export type { FailureReason };

/** One `Set-Cookie` line as the `cookies().set` arguments of Next. Only what the API sets is read. */
export interface ParsedCookie {
  readonly name: string;
  readonly value: string;
  readonly maxAge?: number;
  readonly expires?: Date;
}

export function parseSetCookie(line: string): ParsedCookie | null {
  const [pair = '', ...attrs] = line.split(';').map((p) => p.trim());
  const eq = pair.indexOf('=');
  if (eq <= 0) return null;
  const out: { name: string; value: string; maxAge?: number; expires?: Date } = {
    name: pair.slice(0, eq),
    value: pair.slice(eq + 1),
  };
  for (const a of attrs) {
    const [k = '', v = ''] = a.split('=');
    if (k.toLowerCase() === 'max-age' && Number.isFinite(Number(v))) out.maxAge = Number(v);
    if (k.toLowerCase() === 'expires' && !Number.isNaN(Date.parse(v))) out.expires = new Date(v);
  }
  return out;
}
