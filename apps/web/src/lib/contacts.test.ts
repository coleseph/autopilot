/** T-604 contacts page calls: cookies only for signed-in calls, none for the public opt-out. */
import { describe, expect, it } from 'vitest';
import { addContact, loadContacts, markContactSuppressed, sendOptOut } from './contacts-api.js';

const ORIGIN = 'http://api.internal';
const COOKIES = '__Host-ap_session=s1; __Host-ap_csrf=tok; tracker=evil';
const ID = '0190f000-0000-7000-8000-00000000000b';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function recorder(handler: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(handler());
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('contacts api calls', () => {
  it('lists with the app cookies only', async () => {
    const { f, calls } = recorder(() => json({ items: [] }));
    const res = await loadContacts({ apiOrigin: ORIGIN, cookieHeader: COOKIES, fetch: f });
    expect(res).toEqual({ ok: true, value: [] });
    expect(calls[0]?.url).toBe(`${ORIGIN}/v1/contacts`);
    expect((calls[0]?.init.headers as Record<string, string>)['cookie']).toBe(
      '__Host-ap_session=s1; __Host-ap_csrf=tok',
    );
  });

  it('adds with the typed body and returns the result', async () => {
    const { f, calls } = recorder(() => json({ result: 'added' }));
    const res = await addContact(
      { apiOrigin: ORIGIN, cookieHeader: COOKIES, fetch: f },
      { name: 'Pat Lee', email: 'pat@example.com', roleTitle: '' },
    );
    expect(res).toEqual({ ok: true, value: 'added' });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      name: 'Pat Lee',
      email: 'pat@example.com',
    });
  });

  it('marks a contact by id only', async () => {
    const { f, calls } = recorder(() => json({ ok: true }));
    const res = await markContactSuppressed(
      { apiOrigin: ORIGIN, cookieHeader: COOKIES, fetch: f },
      ID,
    );
    expect(res).toEqual({ ok: true, value: true });
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({ contactId: ID });
  });

  it('opt-out sends no cookies and reports unavailable without an API', async () => {
    const { f, calls } = recorder(() => json({ ok: true }));
    expect(await sendOptOut(ORIGIN, 'a@example.com', f)).toBe('ok');
    expect(calls[0]?.url).toBe(`${ORIGIN}/v1/optout`);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain('cookie');
    expect(await sendOptOut(undefined, 'a@example.com')).toBe('unavailable');
  });
});
