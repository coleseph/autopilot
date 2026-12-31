/** T-991: the typed code goes to the API in a body, and the answer stays on this app. */
import { describe, expect, it, vi } from 'vitest';
import { enterInvite } from './auth-flow.js';

const post = (code?: string): Request => {
  const body = new URLSearchParams(code === undefined ? {} : { code });
  return new Request('https://app.autopilot.test/auth/invite', { method: 'POST', body });
};
const api = 'https://api.autopilot.test';

describe('entering an invitation (T-991)', () => {
  it('T-991 AC 4: sends the code in the body and keeps it out of every address', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(
        new Response('{"ok":true}', { headers: { 'set-cookie': '__Host-ap_invite=x; Path=/' } }),
      ),
    );
    const res = await enterInvite(post('SECRET-CODE'), { apiOrigin: api, fetch });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/login?reason=invite_ready');
    expect(res.headers.getSetCookie()).toEqual(['__Host-ap_invite=x; Path=/']);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(`${api}/v1/auth/invite`);
    expect(init?.body).toBe('{"code":"SECRET-CODE"}');
  });

  it('asks again without calling the API when nothing usable was typed', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    for (const code of [undefined, '  ', 'x'.repeat(65)]) {
      const res = await enterInvite(post(code), { apiOrigin: api, fetch });
      expect(res.headers.get('location')).toContain('/login?reason=invite');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('T-991 AC 1: a phone hand-off stays one through the code step', async () => {
    const body = new URLSearchParams({ code: 'CODE', flow: 'mobile' });
    const request = new Request('https://app.autopilot.test/auth/invite', { method: 'POST', body });
    const res = await enterInvite(request, {
      apiOrigin: api,
      fetch: () => Promise.resolve(new Response('{"ok":true}')),
    });
    expect(res.headers.get('location')).toBe('/login?reason=invite_ready&flow=mobile');
  });

  it('says sign-in is unavailable when the API cannot take the code', async () => {
    for (const fetch of [
      () => Promise.resolve(new Response('', { status: 503 })),
      () => Promise.reject(new Error('down')),
    ]) {
      const res = await enterInvite(post('CODE'), { apiOrigin: api, fetch });
      expect(res.headers.get('location')).toContain('reason=unavailable');
    }
    const none = await enterInvite(post('CODE'), { apiOrigin: undefined });
    expect(none.headers.get('location')).toContain('reason=unavailable');
  });
});
