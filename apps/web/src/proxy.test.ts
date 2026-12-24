/** T-805: the proxy gives every request its own render trace id and drops a visitor's copy. */
import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { RENDER_TRACE_HEADER } from './lib/render-trace.js';
import { proxy } from './proxy.js';

/** Next reports request-header overrides on the response as `x-middleware-request-<name>`. */
const forwarded = (res: Response): string | null =>
  res.headers.get(`x-middleware-request-${RENDER_TRACE_HEADER}`);

describe('proxy render trace (T-805)', () => {
  it('sets a fresh 32-hex render trace id on each request', () => {
    const a = forwarded(proxy(new NextRequest('http://web.test/today')));
    const b = forwarded(proxy(new NextRequest('http://web.test/today')));
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(b).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });

  it('replaces a render trace id sent by the visitor, and never sends it back to the browser', () => {
    const visitor = 'c'.repeat(32);
    const res = proxy(
      new NextRequest('http://web.test/today', { headers: { [RENDER_TRACE_HEADER]: visitor } }),
    );
    expect(forwarded(res)).toMatch(/^[0-9a-f]{32}$/);
    expect(forwarded(res)).not.toBe(visitor);
    expect(res.headers.get(RENDER_TRACE_HEADER)).toBeNull();
  });
});
