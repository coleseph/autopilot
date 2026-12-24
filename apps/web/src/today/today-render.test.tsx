/**
 * T-725 AC 3: with every API call delayed 100 ms, Today's server render completes in under 250 ms
 * (the reads run side by side, not one after another) and the shell flushes before any data.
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
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
      ready: () => Promise.resolve([]),
      get: () => Promise.resolve(null),
    });
    registerInsightSource({
      top: async () => {
        insightCalls++;
        await sleep(DELAY);
        return null;
      },
    });

    const t0 = performance.now();
    const page = TodayPage();
    // The page function itself reads nothing: the shell (heading, banner, fallbacks) is ready
    // before any data call starts, and each section is its own Suspense boundary.
    expect(performance.now() - t0).toBeLessThan(DELAY / 2);
    expect(calls + pipelineCalls + insightCalls).toBe(0);
    const boundaries = flatten(page).filter((n) => n.type === Suspense);
    // Three data sections plus the consent sheet (T-924), which renders nothing once answered.
    expect(boundaries).toHaveLength(4);
    for (const b of boundaries.filter((x) => x.props.fallback !== null))
      expect(b.props.fallback).toBeTruthy();

    const stream = await renderToReadableStream(page);
    await stream.allReady;
    const total = performance.now() - t0;
    expect(calls).toBeGreaterThan(0);
    expect(pipelineCalls).toBe(1);
    expect(insightCalls).toBe(1);
    expect(total).toBeGreaterThanOrEqual(DELAY);
    expect(total).toBeLessThan(250);
  });
});
