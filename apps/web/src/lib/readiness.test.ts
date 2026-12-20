import { describe, expect, it } from 'vitest';
import { webReadiness } from './readiness.js';

const ok =
  (status: number): typeof fetch =>
  () =>
    Promise.resolve(new Response('{}', { status }));
const down: typeof fetch = () => Promise.reject(new Error('x'));

describe('web readiness (T-702)', () => {
  const env = { API_INTERNAL_ORIGIN: 'http://api.autopilot.internal:8080' };
  it('is ready when the API answers 200', async () => {
    expect(await webReadiness(env, ok(200))).toEqual({ ok: true });
  });
  it('is not ready on a 503, a network error, or no API origin', async () => {
    expect(await webReadiness(env, ok(503))).toEqual({ ok: false });
    expect(await webReadiness(env, down)).toEqual({ ok: false });
    expect(await webReadiness({}, ok(200))).toEqual({ ok: false });
  });
  it('asks the API’s /readyz and refuses redirects', async () => {
    let seen = '';
    let redirect: RequestRedirect | undefined;
    const spy = ((url: string, init?: RequestInit) => {
      seen = url;
      redirect = init?.redirect;
      return Promise.resolve(new Response('{}', { status: 200 }));
    }) as unknown as typeof fetch;
    await webReadiness(env, spy);
    expect(seen).toBe('http://api.autopilot.internal:8080/readyz');
    expect(redirect).toBe('error');
  });
});
