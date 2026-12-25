/**
 * A real T-910 session over the fake auth API, as the root's data source (T-912 part 4 tests).
 * Calls other than the auth routes are answered from `answers`, by "METHOD /path", and recorded
 * with whether they carried a bearer, so a test can tell what reached the API.
 */
import { createSession } from '../../session/session';
import { createStepUp } from '../../session/step-up/controller';
import { createFakeAuthApi } from '../../session/testing/fake-api';
import {
  memoryFirstRun,
  memoryVault,
  scriptedBrowser,
  testPorts,
} from '../../session/testing/ports';
import { CONFIG } from '../../session/testing/setup';
import type { SessionPorts } from '../../session/ports';
import type { AppSource, LockPort } from '../app-data';

type SessionSource = Extract<AppSource, { kind: 'session' }>;

export interface SourceRig {
  readonly source: SessionSource;
  /** Every non-auth request, as "METHOD /path" plus " bearer" when it carried one. */
  readonly seen: string[];
  /** Engages or releases the app lock. */
  setLocked(locked: boolean): void;
}

function lockSignal() {
  const listeners = new Set<(locked: boolean) => void>();
  let locked = false;
  const emit = (next: boolean) => {
    locked = next;
    for (const l of listeners) l(next);
  };
  const signal: LockPort = {
    isLocked: () => locked,
    unlock: () => {
      emit(false);
      return Promise.resolve(true);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return { signal, set: emit };
}

function failure(status: number): Response {
  const traceId = 'ab'.repeat(16);
  return new Response(JSON.stringify({ error: { code: 'unavailable', message: 'm', traceId } }), {
    status,
    headers: {
      'content-type': 'application/json',
      traceparent: `00-${traceId}-${'cd'.repeat(8)}-01`,
    },
  });
}

function urlOf(input: string | URL | Request): URL {
  return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
}

export async function sessionSource(input: {
  readonly signIn: boolean;
  readonly answers?: Readonly<Record<string, unknown>>;
  /** Told about each failed call (T-936 D9). */
  readonly onCallFailed?: SessionPorts['onCallFailed'];
  /** After sign-in, every auth.me answers this status (a failing API). */
  readonly failWith?: number;
}): Promise<SourceRig> {
  let clockNow = (): number => Date.now();
  const api = createFakeAuthApi(CONFIG.apiOrigin, { now: () => clockNow() });
  const seen: string[] = [];
  const answers = input.answers ?? {};
  let failing = false;
  const fetch = ((req: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${urlOf(req).pathname}`;
    if (failing && key === 'GET /v1/auth/me')
      return Promise.resolve(failure(input.failWith ?? 503));
    if (!(key in answers)) return api.fetch(req, init);
    const bearer = new Headers(init?.headers).get('authorization')?.startsWith('Bearer ');
    seen.push(bearer === true ? `${key} bearer` : key);
    return Promise.resolve(
      new Response(JSON.stringify(answers[key]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  }) as typeof globalThis.fetch;
  const ports = testPorts({
    fetch,
    browser: scriptedBrowser((url, returnUrl) => api.page(url, returnUrl)),
    vault: memoryVault(null),
    firstRun: memoryFirstRun(true),
  });
  clockNow = () => ports.clock.now();
  const session = createSession(
    input.onCallFailed === undefined ? ports : { ...ports, onCallFailed: input.onCallFailed },
    CONFIG,
  );
  await session.start();
  if (input.signIn) await session.signIn();
  failing = input.failWith !== undefined;
  const stepUp = createStepUp({ ports, config: CONFIG, transport: session.transport });
  const lock = lockSignal();
  return {
    source: { kind: 'session', session, stepUp, lock: lock.signal },
    seen,
    setLocked: lock.set,
  };
}
