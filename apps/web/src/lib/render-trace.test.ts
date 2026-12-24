/** T-805 AC 4: one render, one trace; a visitor cannot steer the id; calls differ only by span. */
import { describe, expect, it } from 'vitest';
import { fetchSession } from './api-session.js';
import { sendUnsubscribe } from './notify-api.js';
import {
  mintRenderTraceId,
  renderTraceOf,
  RENDER_TRACE_HEADER,
  withRenderTrace,
} from './render-trace.js';
import { call } from './support-api.js';
import { authMe, callRoute } from '@autopilot/contracts';

const HEX32 = /^[0-9a-f]{32}$/;
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/;
const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
  );
const ME = {
  userId: '0190f000-0000-7000-8000-00000000000a',
  audience: 'web',
  stepUpFresh: false,
  aiAllowed: false,
  aiConsent: { ask: true, answer: null, version: 1 },
  linkPending: false,
};

describe('render trace id (T-805 section 6)', () => {
  it('mints 32 hex characters, never all zero, and a different id each time', () => {
    const a = mintRenderTraceId();
    const b = mintRenderTraceId();
    expect(a).toMatch(HEX32);
    expect(a).not.toBe(b);
    // A source that returns zeros once is asked again; one that only returns zeros is refused.
    let calls = 0;
    const flaky = (n: number) => (calls++ === 0 ? new Uint8Array(n) : new Uint8Array(n).fill(7));
    expect(mintRenderTraceId(flaky)).toBe('07'.repeat(16));
    expect(() => mintRenderTraceId((n) => new Uint8Array(n))).toThrow('only zeros');
  });

  it('drops a visitor-supplied header, sets its own and leaves the incoming headers alone', () => {
    const incoming = new Headers({ [RENDER_TRACE_HEADER]: 'a'.repeat(32), 'user-agent': 'x' });
    const out = withRenderTrace(incoming);
    expect(out.get(RENDER_TRACE_HEADER)).toMatch(HEX32);
    expect(out.get(RENDER_TRACE_HEADER)).not.toBe('a'.repeat(32));
    expect(out.get('user-agent')).toBe('x');
    expect(incoming.get(RENDER_TRACE_HEADER)).toBe('a'.repeat(32));
    expect(withRenderTrace(new Headers()).get(RENDER_TRACE_HEADER)).not.toBe(
      withRenderTrace(new Headers()).get(RENDER_TRACE_HEADER),
    );
  });

  it('reads the id back only when it is a valid, non-zero trace id', () => {
    const h = (v: string | null) => new Headers(v === null ? {} : { [RENDER_TRACE_HEADER]: v });
    expect(renderTraceOf(h('ab'.repeat(16)))).toBe('ab'.repeat(16));
    expect(renderTraceOf(h(null))).toBeUndefined();
    expect(renderTraceOf(h('0'.repeat(32)))).toBeUndefined();
    expect(renderTraceOf(h('not-a-trace'))).toBeUndefined();
    expect(renderTraceOf(h('AB'.repeat(16)))).toBeUndefined();
  });

  it('two API calls in one render share the trace id and differ in the span id', async () => {
    const seen: string[] = [];
    const traceId = mintRenderTraceId();
    const deps = {
      apiOrigin: 'http://api.test:3001',
      cookieHeader: '__Host-ap_session=abc',
      traceId: () => traceId,
      fetch: (_url: unknown, init?: RequestInit) => {
        seen.push(new Headers(init?.headers).get('traceparent') ?? '');
        return json(ME);
      },
    };
    await call(deps, (opts) => callRoute(authMe, undefined, opts));
    await call(deps, (opts) => callRoute(authMe, undefined, opts));
    const parts = seen.map((t) => TRACEPARENT.exec(t));
    expect(parts.every((p) => p !== null)).toBe(true);
    expect(parts[0]?.[1]).toBe(traceId);
    expect(parts[1]?.[1]).toBe(traceId);
    expect(parts[0]?.[2]).not.toBe(parts[1]?.[2]);
  });

  it('a call with no render trace still sends a fresh, valid traceparent', async () => {
    const seen: string[] = [];
    await call(
      {
        apiOrigin: 'http://api.test:3001',
        cookieHeader: '__Host-ap_session=abc',
        fetch: (_u: unknown, init?: RequestInit) => {
          seen.push(new Headers(init?.headers).get('traceparent') ?? '');
          return json(ME);
        },
      },
      (opts) => callRoute(authMe, undefined, opts),
    );
    expect(seen[0]).toMatch(TRACEPARENT);
  });

  it('the session lookup and the unsubscribe call join the render trace too', async () => {
    const traceId = mintRenderTraceId();
    const seen: string[] = [];
    const fetchImpl = (_u: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get('traceparent') ?? '');
      return json(ME);
    };
    await fetchSession({
      apiOrigin: 'http://api.test:3001',
      cookieHeader: '__Host-ap_session=abc',
      traceId: () => traceId,
      fetch: fetchImpl,
    });
    await sendUnsubscribe(
      'http://api.test:3001',
      'a'.repeat(43),
      'all',
      fetchImpl,
      undefined,
      traceId,
    );
    expect(seen).toHaveLength(2);
    expect(TRACEPARENT.exec(seen[0] ?? '')?.[1]).toBe(traceId);
    expect(TRACEPARENT.exec(seen[1] ?? '')?.[1]).toBe(traceId);
  });
});
