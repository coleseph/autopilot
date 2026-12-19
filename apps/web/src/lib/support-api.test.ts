import { describe, expect, it } from 'vitest';
import {
  cookieValue,
  createGrant,
  loadSupportPage,
  revokeGrant,
  startStepUp,
  verifyStepUp,
} from './support-api.js';

const ORIGIN = 'http://api.internal';
const COOKIES = '__Host-ap_session=s1; __Host-ap_csrf=tok%2B1; tracker=evil';
const GRANT = {
  id: '3f0c2a64-6f5e-4f33-9d0e-0a6d1d1f3b11',
  scopes: ['account'],
  ticketRef: null,
  createdAt: '2026-12-19T00:00:00.000Z',
  expiresAt: '2026-12-20T00:00:00.000Z',
  revokedAt: null,
};
const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...Object.fromEntries(new Headers(headers)) },
  });
const err = (status: number, code: string, details?: unknown[]) =>
  json(
    { error: { code, message: 'm', traceId: 't', ...(details === undefined ? {} : { details }) } },
    status,
  );

function recorder(handler: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(handler(url, init));
  }) as unknown as typeof fetch;
  return { f, calls };
}
const deps = (f: typeof fetch, cookieHeader = COOKIES) => ({
  apiOrigin: ORIGIN,
  cookieHeader,
  fetch: f,
});

describe('support api calls', () => {
  it('forwards only the app cookies and the CSRF token', async () => {
    const { f, calls } = recorder(() => json(GRANT));
    const res = await createGrant(deps(f), { scopes: ['account'], duration: '1h' });
    expect(res).toEqual({ ok: true, value: GRANT });
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['cookie']).toBe('__Host-ap_session=s1; __Host-ap_csrf=tok%2B1');
    expect(headers['x-csrf-token']).toBe('tok+1');
    expect(calls[0]?.url).toBe(`${ORIGIN}/v1/support/grants`);
  });

  it('adds the step-up cookie from a fresh verification', async () => {
    const { f, calls } = recorder(() => json(GRANT));
    await createGrant(deps(f), { scopes: ['account'], duration: '1h' }, '__Host-ap_stepup=g1');
    expect((calls[0]?.init.headers as Record<string, string>)['cookie']).toContain(
      '__Host-ap_stepup=g1',
    );
  });

  it('maps API failures to a closed set of reasons without the message', async () => {
    const cases: [number, string, unknown[] | undefined, string][] = [
      [401, 'unauthenticated', undefined, 'signed_out'],
      [403, 'step_up_required', undefined, 'step_up_required'],
      [403, 'step_up_required', [{ path: 'factor', code: 'enroll_factor' }], 'enroll_factor'],
      [409, 'conflict', undefined, 'limit_reached'],
      [400, 'invalid_request', undefined, 'invalid'],
      [404, 'not_found', undefined, 'not_found'],
      [500, 'internal', undefined, 'unavailable'],
    ];
    for (const [status, code, details, reason] of cases) {
      const { f } = recorder(() => err(status, code, details));
      const res = await createGrant(deps(f), { scopes: ['account'], duration: '1h' });
      expect(res).toEqual({ ok: false, reason });
    }
  });

  it('fails closed without an origin, cookies or a reachable API', async () => {
    const { f } = recorder(() => json(GRANT));
    expect(
      await revokeGrant({ apiOrigin: undefined, cookieHeader: COOKIES, fetch: f }, 'x'),
    ).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(await revokeGrant(deps(f, 'tracker=1'), 'x')).toEqual({
      ok: false,
      reason: 'signed_out',
    });
    const down = (() => Promise.reject(new Error('down'))) as unknown as typeof fetch;
    expect(await startStepUp(deps(down))).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('loads grants and activity together', async () => {
    const { f } = recorder((url) =>
      url.includes('/activity')
        ? json({ items: [], nextBefore: '2026-12-01T00:00:00.000Z' })
        : json({ items: [GRANT] }),
    );
    const res = await loadSupportPage(deps(f));
    expect(res).toEqual({ ok: true, value: { grants: [GRANT], activity: [], hasMore: true } });
  });

  it('verifies a code and returns only the app cookies the API set', async () => {
    const { f, calls } = recorder(() =>
      json({ method: 'totp' }, 200, {
        'set-cookie': '__Host-ap_stepup=g1; Path=/; HttpOnly; Secure',
      }),
    );
    const res = await verifyStepUp(deps(f), 'c1', '123456');
    expect(res).toMatchObject({ ok: true, value: { cookieHeader: '__Host-ap_stepup=g1' } });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      challengeId: 'c1',
      code: '123456',
    });
    const bad = recorder(() => err(400, 'invalid_request'));
    expect(await verifyStepUp(deps(bad.f), 'c1', '000000')).toEqual({
      ok: false,
      reason: 'invalid',
    });
  });

  it('reads cookie values safely', () => {
    expect(cookieValue(COOKIES, '__Host-ap_csrf')).toBe('tok+1');
    expect(cookieValue('a=%E0%A4%A', 'a')).toBeUndefined();
    expect(cookieValue(COOKIES, 'missing')).toBeUndefined();
  });
});
