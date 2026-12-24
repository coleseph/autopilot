/**
 * T-811: runs the web app's server actions against the real API routes, in process. `buildApp` runs
 * with the route-level test services of apps/api/test, so each action goes through the real contract
 * (request validation, response validation, CSRF, the step-up and error mapping) and the web code
 * under test is the unchanged action, its `*-api.ts` client and the shared client package.
 *
 * Wiring, in a test file (the mocks must sit in the file so Vitest hoists them):
 *
 *   vi.mock('next/headers', async () => (await import('./next-mocks.js')).headersModule);
 *   vi.mock('next/navigation', async () => (await import('./next-mocks.js')).navigationModule);
 *   vi.mock('next/cache', async () => (await import('./next-mocks.js')).cacheModule);
 *
 * It lives in tools/ because an app may not import another app (no-apps-cross-import).
 */
import { STATUS_BY_CODE, type ErrorCode, type RouteContract } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach } from 'vitest';
import { buildApp } from '../../apps/api/src/app.js';
import type { AppDeps } from '../../apps/api/src/deps.js';
import { errors, R1, R2, testDeps, USER_A, USER_B } from '../../apps/api/test/helpers.js';
import { jar, Redirected, revalidated } from './next-mocks.js';

export { R1, R2, Redirected, USER_A, USER_B, revalidated };

export const API_ORIGIN = 'http://api.web-actions.test';

/** A failure the API answers for one route, in the API's own error shape (status from the code). */
export interface Fault {
  readonly route: RouteContract;
  readonly code: ErrorCode;
  /** Field issues, e.g. `[{ code: 'enroll_factor' }]` for a step-up that needs a new factor. */
  readonly details?: readonly { path: string; code: string; message: string }[];
}

export interface WebHarness {
  readonly app: FastifyInstance;
  /** Calls the API saw, in order: `POST /v1/contacts`. */
  readonly calls: string[];
  /** Whether the API saw a call to this route. */
  called(route: RouteContract): boolean;
  /** Makes the next matching call fail with this status (once, then the route works again). */
  failNext(fault: Fault): void;
  /** Signs the visitor out: no session cookie. */
  signOut(): void;
}

interface State {
  app: FastifyInstance;
  calls: string[];
  faults: Fault[];
  user: string | undefined;
}

let state: State | undefined;
const realFetch = globalThis.fetch;
const realOrigin = process.env.API_INTERNAL_ORIGIN;

/** `/v1/jobs/:id` as a pattern that matches `/v1/jobs/abc`. */
export function pathPattern(route: RouteContract): RegExp {
  return new RegExp(`^${route.path.replace(/:[A-Za-z0-9_]+/g, '[^/]+')}$`);
}

async function viaApi(input: Request | URL | string, init?: RequestInit): Promise<Response> {
  const s = state;
  if (!s) throw new Error('no web harness: call useWebHarness() in the test file');
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin !== API_ORIGIN) throw new Error(`unexpected network call to ${url.origin}`);
  const key = `${request.method} ${url.pathname}`;
  s.calls.push(key);
  const at = s.faults.findIndex(
    (f) => f.route.method === request.method && pathPattern(f.route).test(url.pathname),
  );
  if (at >= 0) {
    const [fault] = s.faults.splice(at, 1);
    const code = fault?.code ?? 'internal';
    return new Response(
      JSON.stringify({
        error: {
          code,
          message: 'planted API message',
          traceId: 'trace-planted',
          ...(fault?.details ? { details: fault.details } : {}),
        },
      }),
      { status: STATUS_BY_CODE[code], headers: { 'content-type': 'application/json' } },
    );
  }
  const headers: Record<string, string> = {};
  request.headers.forEach((v, k) => {
    headers[k] = v;
  });
  // The test principal resolver reads the user from a header; a real deployment reads the cookie.
  if (s.user !== undefined && (headers.cookie ?? '').includes('__Host-ap_session=')) {
    headers['x-test-user'] = s.user;
  }
  const body =
    request.method === 'GET' || request.method === 'HEAD' ? undefined : await request.text();
  const res = await s.app.inject({
    method: request.method as 'GET',
    url: url.pathname + url.search,
    headers,
    ...(body === undefined || body === '' ? {} : { payload: body }),
  });
  return new Response(res.rawPayload, {
    status: res.statusCode,
    headers: res.headers as Record<string, string>,
  });
}

/** Boots the API and signs `user` in; call once at the top of a test file's `describe`. */
export function useWebHarness(
  over: Partial<AppDeps> = {},
  user: string = USER_A,
): { current(): WebHarness } {
  let harness: WebHarness | undefined;
  beforeEach(async () => {
    errors.length = 0;
    revalidated.length = 0;
    const app = await buildApp(testDeps(over));
    await app.ready();
    state = { app, calls: [], faults: [], user };
    jar.clear();
    jar.set('__Host-ap_session', 'session-1');
    jar.set('__Host-ap_csrf', 'csrf-1');
    process.env.API_INTERNAL_ORIGIN = API_ORIGIN;
    globalThis.fetch = viaApi as typeof fetch;
    const s = state;
    harness = {
      app,
      calls: s.calls,
      called: (route) =>
        s.calls.some(
          (c) =>
            c.startsWith(`${route.method} `) &&
            pathPattern(route).test(c.slice(route.method.length + 1)),
        ),
      failNext: (f) => void s.faults.push(f),
      signOut: () => void jar.delete('__Host-ap_session'),
    };
  });
  afterEach(async () => {
    globalThis.fetch = realFetch;
    if (realOrigin === undefined) delete process.env.API_INTERNAL_ORIGIN;
    else process.env.API_INTERNAL_ORIGIN = realOrigin;
    await state?.app.close();
    state = undefined;
    harness = undefined;
  });
  return {
    current: () => {
      if (!harness) throw new Error('harness not started (use it inside a test)');
      return harness;
    },
  };
}

/** Runs an action that ends in `redirect()` and returns where it went (or `null` if it returned). */
export async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
  try {
    await run();
    return null;
  } catch (err) {
    if (err instanceof Redirected) return err.url;
    throw err;
  }
}

/** Builds a FormData from plain fields. */
export function form(fields: Record<string, string | undefined>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, v);
  return f;
}

/** The API errors every failing action is run against, with the reason the web maps each to. */
export const API_FAILURES = [
  ['unauthenticated', 'signed_out'],
  ['rate_limited', 'limit_reached'],
  ['unavailable', 'unavailable'],
  ['internal', 'unavailable'],
] as const satisfies readonly (readonly [ErrorCode, string])[];
