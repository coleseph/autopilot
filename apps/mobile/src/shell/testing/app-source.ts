/**
 * A real T-910 session over the fake auth API, as the root's data source (T-912 part 4 tests).
 * Calls other than the auth routes are answered from `answers`, by "METHOD /path", and recorded
 * with whether they carried a bearer, so a test can tell what reached the API.
 */
import { createSession } from '../../session/session';
import { createStepUp } from '../../session/step-up/controller';
import { createFakeAuthApi, type FakeAuthApi } from '../../session/testing/fake-api';
import {
  memoryFirstRun,
  memoryVault,
  scriptedBrowser,
  testPorts,
} from '../../session/testing/ports';
import { CONFIG } from '../../session/testing/setup';
import type { AppSource, LockPort } from '../app-data';

type SessionSource = Extract<AppSource, { kind: 'session' }>;

export interface SourceRig {
  readonly source: SessionSource;
  /** Every non-auth request, as "METHOD /path" plus " bearer" when it carried one. */
  readonly seen: string[];
  /** The fake auth API, for a test that disconnects or expires the phone. */
  readonly api: FakeAuthApi;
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

function urlOf(input: string | URL | Request): URL {
  return new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
}

export async function sessionSource(input: {
  readonly signIn: boolean;
  readonly answers?: Readonly<Record<string, unknown>>;
}): Promise<SourceRig> {
  let clockNow = (): number => Date.now();
  const api = createFakeAuthApi(CONFIG.apiOrigin, { now: () => clockNow() });
  const seen: string[] = [];
  const answers = input.answers ?? {};
  const fetch = ((req: string | URL | Request, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${urlOf(req).pathname}`;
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
  const session = createSession(ports, CONFIG);
  await session.start();
  if (input.signIn) await session.signIn();
  const stepUp = createStepUp({ ports, config: CONFIG, transport: session.transport });
  const lock = lockSignal();
  return {
    source: { kind: 'session', session, stepUp, lock: lock.signal },
    seen,
    api,
    setLocked: lock.set,
  };
}
