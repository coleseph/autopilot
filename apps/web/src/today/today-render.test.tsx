/**
 * T-725 AC 3: with every API call delayed 100 ms, Today's server render completes in under 250 ms
 * (the reads run side by side, not one after another) and the shell flushes before any data.
 *
 * T-814: the delays run on a fake setTimeout, so the test proves the reads overlap by the clock it
 * controls: the render is not ready 1 ms before one delay has passed, and is ready right after.
 * Read one after another, it would need two or three delays.
 */
import { Suspense, type ReactElement, type ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/headers', () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () =>
    Promise.resolve({
      getAll: () => [{ name: '__Host-ap_session', value: 'abc' }],
    }),
}));
vi.mock('../app/(app)/actions.js', () => ({ resolveNeedsYouAction: () => undefined }));

const DELAY = 100;

interface El {
  readonly type: unknown;
  readonly props: { readonly children?: ReactNode; readonly fallback?: ReactNode };
}
function flatten(node: ReactNode): El[] {
  if (Array.isArray(node)) return node.flatMap((n: ReactNode) => flatten(n));
  if (node === null || typeof node !== 'object') return [];
  const el = node as ReactElement as unknown as El;
  return [el, ...flatten(el.props.children)];
}
const sleep = (ms: number) =>
  new Promise<void>((r) => {
    // Faked in the test below (vi.useFakeTimers): no wall-clock wait.
    // eslint-disable-next-line autopilot/no-test-sleep
    setTimeout(r, ms);
  });
/** Lets React and the stubbed reads run their microtasks and macrotasks, without a clock. */
const settle = async (rounds = 20) => {
  for (let i = 0; i < rounds; i += 1) await new Promise<void>((r) => setImmediate(r));
};

/** The other reads and writes of a pipeline source: none is used by these tests. */
const NOTHING_ELSE = {
  ready: () => Promise.resolve([]),
  get: () => Promise.resolve(null),
  receipt: () => Promise.resolve(null),
  withdraw: () => Promise.resolve(null),
  markSent: () => Promise.resolve({ ok: true as const }),
  undoMarkSent: () => Promise.resolve({ ok: true as const }),
};

const { registerPipelineSource } = await import('../pipeline/source.js');
const { registerInsightSource } = await import('./insight.js');
const { default: TodayPage } = await import('../app/(app)/page.js');

describe('Today streams and loads in parallel (T-725)', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.unstubAllEnvs();
  });

  it('T-725: flushes the shell first and finishes within 250 ms with each call delayed 100 ms', async () => {
    vi.stubEnv('API_INTERNAL_ORIGIN', 'http://api.test');
    let calls = 0;
    let pipelineCalls = 0;
    let insightCalls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls++;
      await sleep(DELAY);
      return new Response(JSON.stringify({ items: [], nextCursor: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    registerPipelineSource({
      list: async () => {
        pipelineCalls++;
        await sleep(DELAY);
        return [];
      },
      ...NOTHING_ELSE,
    });
    registerInsightSource({
      top: async () => {
        insightCalls++;
        await sleep(DELAY);
        return null;
      },
    });

    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const page = TodayPage();
      // The page function itself reads nothing: the shell (heading, banner, fallbacks) is ready
      // before any data call starts, and each section is its own Suspense boundary.
      expect(calls + pipelineCalls + insightCalls).toBe(0);
      const boundaries = flatten(page).filter((n) => n.type === Suspense);
      expect(boundaries).toHaveLength(4); // three data sections and the consent sheet (T-924)
      expect(boundaries.filter((b) => !b.props.fallback)).toHaveLength(1); // only the sheet has none
      const stream = await renderToReadableStream(page);
      let ready = false;
      void stream.allReady.then(() => (ready = true));
      await settle();
      await vi.advanceTimersByTimeAsync(DELAY - 1);
      await settle();
      expect(ready).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      // Every read finished within one delay: they ran side by side, well under 250 ms.
      expect(ready).toBe(true);
      expect(calls).toBeGreaterThan(0);
      expect(pipelineCalls).toBe(1);
      expect(insightCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
