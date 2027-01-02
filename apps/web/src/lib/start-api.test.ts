import { describe, expect, it, vi } from 'vitest';
import { getStart, parseSetCookie, putFacts } from './start-api.js';

const EMPTY = {
  state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
  count: { is: 'not_counted' },
  jobs: { is: 'not_counted' },
  rulesOnly: true,
  choice: null,
  lines: [],
  next: null,
  panel: [],
  payCheck: null,
};

const reply = (status: number, body: unknown, cookies: string[] = []): Response => {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
  for (const c of cookies) res.headers.append('set-cookie', c);
  return res;
};

describe('T-867: calls of a visitor without an account', () => {
  it('sends only the start cookie and the signed address, and keeps the cookies the API sets', async () => {
    const seen: { cookie: string | null; assertion: string | null }[] = [];
    const fetcher = vi.fn((_url: unknown, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      seen.push({ cookie: h.get('cookie'), assertion: h.get('x-test-sign') });
      return Promise.resolve(
        reply(200, EMPTY, [
          '__Host-ap_start=NEW; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=86400',
        ]),
      );
    }) as unknown as typeof fetch;
    const res = await putFacts(
      {
        apiOrigin: 'http://api.test',
        cookieHeader: '__Host-ap_start=OLD; __Host-ap_session=SECRET; other=1',
        fetch: fetcher,
        sign: () => ({ 'x-test-sign': 'signed' }),
      },
      { noticeVersion: 1, remove: [], skip: [], decline: [], set: {} },
    );
    expect(seen).toEqual([{ cookie: '__Host-ap_start=OLD', assertion: 'signed' }]);
    expect(res.outcome.ok).toBe(true);
    expect(res.setCookies).toHaveLength(1);
    expect(parseSetCookie(res.setCookies[0] ?? '')).toMatchObject({
      name: '__Host-ap_start',
      value: 'NEW',
      maxAge: 86400,
    });
  });

  it('works for a first visit with no cookie at all', async () => {
    const fetcher = vi.fn(() => Promise.resolve(reply(200, EMPTY))) as unknown as typeof fetch;
    const res = await getStart({ apiOrigin: 'http://api.test', cookieHeader: '', fetch: fetcher });
    expect(res.outcome.ok).toBe(true);
  });

  it('says not_found while the switch is off and unavailable with no API', async () => {
    const closed = vi.fn(() =>
      Promise.resolve(
        reply(404, { error: { code: 'not_found', message: 'Not found', traceId: 't' } }),
      ),
    ) as unknown as typeof fetch;
    const off = await getStart({ apiOrigin: 'http://api.test', cookieHeader: '', fetch: closed });
    expect(off.outcome).toEqual({ ok: false, reason: 'not_found' });
    const none = await getStart({ apiOrigin: undefined, cookieHeader: '' });
    expect(none.outcome).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('reads a cookie that is cleared', () => {
    expect(parseSetCookie('__Host-ap_start=; Path=/; Secure; HttpOnly; Max-Age=0')).toMatchObject({
      value: '',
      maxAge: 0,
    });
    expect(parseSetCookie('garbage')).toBeNull();
  });
});
