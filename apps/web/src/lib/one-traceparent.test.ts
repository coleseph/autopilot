/**
 * T-805 part 4: one `traceparent` leaves per server-side API call, and its trace id is the one the
 * proxy minted for the request (T-817), so the web's error line and the API's lines join on it.
 * `run()` (app-client) puts its own `traceparent` in `getAuth`; the signer's header must win, so a
 * second source can never send a different id. These tests pin that.
 */
import { authMe, callRoute } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { fetchSession } from './api-session.js';
import { signerFor } from './client-assertion.js';
import { sendUnsubscribe } from './notify-api.js';
import { traceIdOf } from './request-error.js';
import { call } from './support-api.js';
import { newTraceparent, traceIdFrom } from './trace.js';

function seen(): { sent: Record<string, string>[]; fetch: typeof fetch } {
  const sent: Record<string, string>[] = [];
  const f: typeof fetch = (_input, init) => {
    sent.push(Object.fromEntries(new Headers(init?.headers).entries()));
    return Promise.resolve(new Response('{}', { status: 500 }));
  };
  return { sent, fetch: f };
}

function request(): { incoming: Headers; traceId: string } {
  const traceparent = newTraceparent();
  const incoming = new Headers({ traceparent, cookie: '__Host-ap_s=x' });
  return { incoming, traceId: traceIdFrom(traceparent) ?? '' };
}

function expectOne(sent: Record<string, string>[], traceId: string): void {
  expect(sent).toHaveLength(1);
  const headers = sent[0] ?? {};
  expect(Object.keys(headers).filter((k) => k.toLowerCase() === 'traceparent')).toHaveLength(1);
  expect(traceIdFrom(headers['traceparent'])).toBe(traceId);
}

describe('one traceparent per API call (T-805 part 4)', () => {
  it('typed call (support-api call): one header, the proxy trace id', async () => {
    const { incoming, traceId } = request();
    const { sent, fetch } = seen();
    await call(
      {
        apiOrigin: 'http://api.internal:3001',
        cookieHeader: '__Host-ap_s=x',
        fetch,
        sign: signerFor(incoming),
      },
      (opts) => callRoute(authMe, undefined, opts),
    );
    expectOne(sent, traceId);
  });

  it('session lookup: one header, the proxy trace id', async () => {
    const { incoming, traceId } = request();
    const { sent, fetch } = seen();
    await fetchSession({
      apiOrigin: 'http://api.internal:3001',
      cookieHeader: '__Host-ap_s=x',
      fetch,
      sign: signerFor(incoming),
    }).catch(() => null);
    expectOne(sent, traceId);
  });

  it('unsubscribe: one header, the proxy trace id', async () => {
    const { incoming, traceId } = request();
    const { sent, fetch } = seen();
    await sendUnsubscribe(
      'http://api.internal:3001',
      'a'.repeat(43),
      'all',
      fetch,
      signerFor(incoming),
    );
    expectOne(sent, traceId);
  });

  it('the web error line logs the id the API saw', async () => {
    const { incoming, traceId } = request();
    const { sent, fetch } = seen();
    await call(
      {
        apiOrigin: 'http://api.internal:3001',
        cookieHeader: '__Host-ap_s=x',
        fetch,
        sign: signerFor(incoming),
      },
      (opts) => callRoute(authMe, undefined, opts),
    );
    expect(traceIdOf({ traceparent: incoming.get('traceparent') ?? undefined })).toBe(
      traceIdFrom(sent[0]?.['traceparent']),
    );
    expect(traceIdOf({ traceparent: incoming.get('traceparent') ?? undefined })).toBe(traceId);
  });
});
