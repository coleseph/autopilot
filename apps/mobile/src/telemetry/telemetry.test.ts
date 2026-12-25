/** T-936 part 2: the phone's crash and health events, from capture to the route. */
import type { Transport } from '@autopilot/app-client';
import { authMe, callRoute, ClientEventsBody, type ClientEvent } from '@autopilot/contracts';
import { buildIdFromEnv, UNSTAMPED_BUILD_ID } from '../config/release';
import { observeCall } from '../data/observed-call';
import {
  crashDraft,
  errorClassOf,
  framesOf,
  installCrashHandler,
  type ErrorUtilsLike,
} from './crash';
import { deviceFieldsOf, osMajorOf, UNRELEASED_VERSION } from './device';
import { batches, CAP_PER_SESSION, EventQueue, QUEUE_MAX } from './queue';
import { screenIdOf } from './screen';
import { createTelemetry, type PendingStore } from './telemetry';

const DEVICE = {
  platform: 'android',
  osMajor: 35,
  appVersion: '1.0.0',
  buildId: '0123456789ab',
} as const;
const queueWith = (random = () => 0) =>
  new EventQueue({ device: () => DEVICE, sessionMs: () => 1200, random });
const TRACE = '4bf92f3577b34da6a3ce929d0e0e4736';
const failedDraft = {
  name: 'call.failed',
  route: 'auth.me',
  status: 0,
  errorCode: 'none',
  durationMs: 10,
  traceId: TRACE,
} as const;

describe('build and device fields (T-936 section 3)', () => {
  it('stamps the commit short sha, prefers EXPO_PUBLIC_BUILD_ID and refuses a malformed one', () => {
    expect(buildIdFromEnv({ GITHUB_SHA: 'abcdef0123456789abcdef0123456789abcdef01' })).toBe(
      'abcdef012345',
    );
    expect(
      buildIdFromEnv({ EXPO_PUBLIC_BUILD_ID: '0123456789ab', GITHUB_SHA: 'f'.repeat(40) }),
    ).toBe('0123456789ab');
    expect(buildIdFromEnv({})).toBe(UNSTAMPED_BUILD_ID);
    expect(() => buildIdFromEnv({ EXPO_PUBLIC_BUILD_ID: 'main' })).toThrow();
  });

  it('reads the OS major as a bounded integer and falls back for an unset version or build', () => {
    expect([osMajorOf('17.4'), osMajorOf(35), osMajorOf('x'), osMajorOf(99)]).toEqual([
      17, 35, 10, 40,
    ]);
    expect(
      deviceFieldsOf({ os: 'ios', osVersion: '18.1', appVersion: undefined, buildId: 'nope' }),
    ).toEqual({
      platform: 'ios',
      osMajor: 18,
      appVersion: UNRELEASED_VERSION,
      buildId: UNSTAMPED_BUILD_ID,
    });
  });
});

describe('the event queue (T-936 D6, AC 1)', () => {
  it('samples app.start and screen.slow 1 in 10 and marks them sample 10', () => {
    expect(queueWith(() => 0.5).add({ name: 'app.start', coldStartMs: 900 })).toBe(false);
    const q = queueWith(() => 0.05);
    expect(q.add({ name: 'app.start', coldStartMs: 900 })).toBe(true);
    expect(q.complete({ name: 'app.start', coldStartMs: 900 })).toMatchObject({
      sample: 10,
      at: 1200,
      ...DEVICE,
    });
  });

  it('caps crashes and failed calls at 10 per session, and the queue at 50', () => {
    const q = queueWith();
    const kept = Array.from({ length: 12 }, () => q.add(failedDraft)).filter(Boolean);
    expect(kept).toHaveLength(CAP_PER_SESSION);
    const full = queueWith();
    let n = 0;
    while (full.add({ name: 'screen.slow', screen: 'index', renderMs: 900 })) n += 1;
    expect(n).toBe(QUEUE_MAX);
  });

  it('keeps only what the contract allows: nothing outside the allow-list is ever queued', () => {
    const q = queueWith();
    expect(q.add({ name: 'screen.slow', screen: 'index', renderMs: 100 })).toBe(false);
    expect(q.add({ ...failedDraft, route: 'Not A Route' })).toBe(false);
    expect(q.add({ ...failedDraft, message: 'leak' } as never)).toBe(false);
    expect(q.size).toBe(0);
  });

  it('sends bodies of at most 20 events and 16 KB, drops a failed body and never retries', async () => {
    const q = queueWith();
    for (let i = 0; i < 25; i++) q.add({ name: 'screen.slow', screen: 'index', renderMs: 900 + i });
    const bodies: number[] = [];
    let first = true;
    await q.flush((events) => {
      bodies.push(events.length);
      expect(ClientEventsBody.safeParse({ events }).success).toBe(true);
      if (first) {
        first = false;
        return Promise.reject(new Error('offline'));
      }
      return Promise.resolve(true);
    });
    expect(bodies).toEqual([20, 5]);
    expect(q.size).toBe(0);
    const big = q.complete(crashDraft(new Error('x'), 'js_fatal', 'index', 1));
    if (big === null) throw new Error('crash draft did not pass the contract');
    const many = Array.from({ length: 40 }, () => ({
      ...big,
      frames: Array.from({ length: 50 }, () => ({ b: 9, l: 9_999_999, c: 999_999 })),
    }));
    for (const body of batches(many))
      expect(JSON.stringify({ events: body }).length).toBeLessThanOrEqual(16 * 1024);
  });
});

describe('crash capture (T-936 D4)', () => {
  const STACK = [
    'TypeError: cannot read the name Ada Lovelace typed into the form',
    '    at submitForm (address at index.android.bundle:1:234567)',
    '    at anonymous (http://10.0.2.2:8081/index.bundle?platform=android:88:3)',
    '    at apply (native)',
    '    at callFunction (InternalBytecode.js:12:5)',
  ].join('\n');

  it('keeps positions only: no message, function name or path', () => {
    const err = new TypeError('cannot read the name Ada Lovelace typed into the form');
    err.stack = STACK;
    const draft = crashDraft(err, 'js_fatal', 'index', 4000.4);
    expect(draft).toMatchObject({
      errorClass: 'TypeError',
      uptimeMs: 4000,
      frames: [
        { b: 0, l: 1, c: 234567 },
        { b: 0, l: 88, c: 3 },
        { b: 1, l: 12, c: 5 },
      ],
    });
    const text = JSON.stringify(draft);
    for (const leak of ['Ada', 'submitForm', 'bundle', 'http', 'InternalBytecode'])
      expect(text).not.toContain(leak);
    expect(
      framesOf(
        Array.from({ length: 80 }, (_, i) => `at f (x.bundle:${String(i + 1)}:1)`).join('\n'),
      ),
    ).toHaveLength(50);
    expect(framesOf(undefined)).toEqual([]);
  });

  it('names the error class from the closed list only', () => {
    class Custom extends Error {
      override name = 'MySecretError';
    }
    expect([
      errorClassOf(new RangeError()),
      errorClassOf(new Custom()),
      errorClassOf('boom'),
    ]).toEqual(['RangeError', 'Error', 'other']);
  });

  it('records the crash, then always hands it to the previous handler, and can be undone', () => {
    const calls: string[] = [];
    let handler: (e: unknown, fatal?: boolean) => void = () => calls.push('previous');
    const previous = handler;
    const errorUtils: ErrorUtilsLike = {
      getGlobalHandler: () => handler,
      setGlobalHandler: (h) => {
        handler = h;
      },
    };
    const undo = installCrashHandler({
      errorUtils,
      screen: () => 'index',
      uptimeMs: () => 5,
      onFatal: () => calls.push('fatal'),
      onNonFatal: () => {
        calls.push('nonfatal');
        throw new Error('recording broke');
      },
    });
    handler(new Error('a'), true);
    handler(new Error('b'), false);
    expect(calls).toEqual(['fatal', 'previous', 'nonfatal', 'previous']);
    undo();
    expect(handler).toBe(previous);
  });

  it('maps expo-router segments to screen ids, with index for anything outside the table', () => {
    expect(screenIdOf([])).toBe('index');
    expect(screenIdOf(['(tabs)', 'more', 'agents'])).toBe('(tabs)/more/agents/index');
    expect(screenIdOf(['nowhere'])).toBe('index');
  });
});

function memoryPending(): PendingStore & { saved: unknown[] } {
  const saved: unknown[] = [];
  let held: Extract<ClientEvent, { name: 'app.crash' }> | null = null;
  return {
    saved,
    save: (e) => {
      saved.push(e);
      held = e;
      return true;
    },
    take: () => {
      const h = held;
      held = null;
      return h === null ? null : { ...h, restarted: true };
    },
  };
}

/** A transport whose fetch answers every call with `status`, recording each path. */
function fakeTransport(status: number, onCallFailed?: Transport['onCallFailed']) {
  const paths: string[] = [];
  const bodies: unknown[] = [];
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 3),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init: { body?: string }) => {
          paths.push(new URL(url).pathname);
          if (init.body !== undefined) bodies.push(JSON.parse(init.body));
          const body =
            status < 400 ? {} : { error: { code: 'internal', message: 'x', traceId: 't' } };
          return Promise.resolve(new Response(JSON.stringify(body), { status }));
        }) as unknown as typeof fetch,
      }),
    ...(onCallFailed === undefined ? {} : { onCallFailed }),
  };
  return { transport, paths, bodies };
}

describe('failed calls carry the trace id they sent (T-936 AC 3)', () => {
  it('a 500 through the data layer becomes call.failed with the contract id and the same trace id', async () => {
    const t = createTelemetry({
      device: () => DEVICE,
      now: () => 0,
      random: () => 0,
      pending: memoryPending(),
    });
    const { transport } = fakeTransport(500, t.callFailed);
    const observed = observeCall(transport);
    const out = await observed.call((opts) => callRoute(authMe, undefined, opts));
    expect(out.ok).toBe(false);
    const { bodies, transport: api } = fakeTransport(202);
    await t.flush(api);
    const events = (bodies[0] as { events: ClientEvent[] }).events;
    expect(events).toEqual([
      expect.objectContaining({
        name: 'call.failed',
        route: 'auth.me',
        status: 500,
        errorCode: 'internal',
        traceId: observed.info().traceId,
      }),
    ]);
  });

  it('a read our own signal cancelled is never reported', async () => {
    const t = createTelemetry({
      device: () => DEVICE,
      now: () => 0,
      random: () => 0,
      pending: memoryPending(),
    });
    const cancel = new AbortController();
    const transport: Transport = {
      ...fakeTransport(200).transport,
      onCallFailed: t.callFailed,
      options: () =>
        Promise.resolve({
          baseUrl: 'http://api.test',
          fetch: () => {
            cancel.abort();
            return Promise.reject(new Error('aborted'));
          },
        }),
    };
    await observeCall(transport, { signal: cancel.signal }).call((opts) =>
      callRoute(authMe, undefined, opts),
    );
    expect(t.queue.size).toBe(0);
  });
});

describe('sending (T-936 D5, D6)', () => {
  it('sends the last session crash first, once, marked restarted, and the start once', async () => {
    const pending = memoryPending();
    const before = createTelemetry({
      device: () => DEVICE,
      now: () => 0,
      random: () => 0,
      pending,
    });
    let handler: (e: unknown, fatal?: boolean) => void = () => undefined;
    before.installCrashes({
      getGlobalHandler: () => handler,
      setGlobalHandler: (h) => (handler = h),
    });
    handler(new TypeError('x'), true);
    expect(pending.saved).toHaveLength(1);

    let clock = 0;
    const after = createTelemetry({
      device: () => DEVICE,
      now: () => clock,
      random: () => 0,
      pending,
    });
    clock = 1500;
    after.started();
    after.started();
    const { bodies, transport } = fakeTransport(202);
    await after.flush(transport);
    await after.flush(transport);
    const names = bodies.flatMap((b) =>
      (b as { events: ClientEvent[] }).events.map(
        (e) => `${e.name}${e.name === 'app.crash' ? `:${String(e.restarted)}` : ''}`,
      ),
    );
    expect(names).toEqual(['app.start', 'app.crash:true']);
    expect((bodies[0] as { events: ClientEvent[] }).events[0]).toMatchObject({ coldStartMs: 1500 });
  });

  it('a failed events call is not reported as call.failed, so the route cannot feed itself', async () => {
    const t = createTelemetry({
      device: () => DEVICE,
      now: () => 0,
      random: () => 0,
      pending: memoryPending(),
    });
    t.queue.add(failedDraft);
    const { transport, paths } = fakeTransport(500, t.callFailed);
    await t.flush(transport);
    expect(paths).toEqual(['/v1/client/events']);
    expect(t.queue.size).toBe(0);
  });
});
