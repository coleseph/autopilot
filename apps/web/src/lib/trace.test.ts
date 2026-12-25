import { describe, expect, it } from 'vitest';
import { signerFor } from './client-assertion.js';
import { newTraceparent, traceIdFrom, validTraceparent } from './trace.js';
import { proxy } from '../proxy.js';
import { NextRequest } from 'next/server';

describe('request trace id (T-817)', () => {
  it('T-817 AC 1: mints a well-formed traceparent, new each time', () => {
    const a = newTraceparent();
    expect(a).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(newTraceparent()).not.toBe(a);
    expect(traceIdFrom(a)).toBe(a.slice(3, 35));
    expect(validTraceparent('00-xyz')).toBeUndefined();
  });

  it('T-817 AC 1: the signer adds the request traceparent to every API call, and drops a malformed one', () => {
    const tp = newTraceparent();
    expect(signerFor(new Headers({ traceparent: tp }), {})('GET', '/x')).toEqual({
      traceparent: tp,
    });
    expect(signerFor(new Headers({ traceparent: 'junk' }), {})('GET', '/x')).toEqual({});
  });

  it('T-817 AC 1: the proxy replaces whatever traceparent the browser sent, with one per request', () => {
    const sent = `00-${'c'.repeat(32)}-${'d'.repeat(16)}-01`;
    const seen = (): string | null =>
      proxy(
        new NextRequest('http://localhost/applications', { headers: { traceparent: sent } }),
      ).headers.get('x-middleware-request-traceparent');
    const first = seen();
    expect(first).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
    expect(first).not.toBe(sent);
    expect(seen()).not.toBe(first);
  });
});
