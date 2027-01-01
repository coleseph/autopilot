/** The two answers on the keep page, and picking a title, against a scripted API (T-869 D2). */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirects: string[] = [];
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    redirects.push(to);
    throw new Error('NEXT_REDIRECT');
  },
}));
const jar = vi.fn();
vi.mock('next/headers', () => ({ cookies: () => Promise.resolve({ set: jar }) }));
vi.mock('../../../lib/session.js', () => ({
  requireSession: () => Promise.resolve({ userId: 'u' }),
}));
const api = vi.fn<(method: string, path: string, body: unknown) => Response>();
vi.mock('../../../lib/server-api.js', () => ({
  serverDeps: () =>
    Promise.resolve({
      apiOrigin: 'http://api.test',
      cookieHeader: '__Host-ap_session=s; __Host-ap_csrf=c; __Host-ap_start=v',
      fetch: (input: string | URL, init?: RequestInit) =>
        Promise.resolve(
          api(
            init?.method ?? 'GET',
            new URL(input).pathname,
            typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
          ),
        ),
    }),
}));

const { discardAction, keepAction, pickTitleAction } = await import('./actions.js');

const ID = '0190f000-0000-7000-8000-0000000000a1';
const GONE = '__Host-ap_start=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax';
const answer = (body: unknown) => Response.json(body, { headers: { 'set-cookie': GONE } });
const conflict = (code: string) =>
  Response.json(
    { error: { code: 'conflict', message: 'no', traceId: 't', details: [{ code }] } },
    { status: 409 },
  );
const go = async (action: (f: FormData) => Promise<void>, fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  await action(f).catch((e: unknown) => {
    if (!(e instanceof Error) || e.message !== 'NEXT_REDIRECT') throw e;
  });
  return redirects.at(-1);
};

describe('keep page actions (T-869)', () => {
  beforeEach(() => {
    redirects.length = 0;
    jar.mockReset();
    api.mockReset();
  });

  it('T-869 AC 5: sends only the answers that were ticked, and clears the start cookie', async () => {
    api.mockImplementation(() => answer({ is: 'claimed', profileId: ID }));
    expect(await go(keepAction, { seen: 's1', more: 'no', usPerson: 'yes' })).toBe(
      '/onboarding?kept=saved',
    );
    expect(api.mock.calls).toEqual([
      ['POST', '/v1/guest-offer', { seen: 's1', eligibility: { usPerson: true } }],
    ]);
    expect(jar).toHaveBeenCalledWith(
      '__Host-ap_start',
      '',
      expect.objectContaining({ maxAge: 0, httpOnly: true, secure: true }),
    );
  });

  it('opens the new profile for somebody who has one, and says when nothing was left', async () => {
    api.mockImplementation(() => answer({ is: 'claimed', profileId: ID }));
    expect(await go(keepAction, { seen: 's1', more: 'yes' })).toBe(
      `/profiles/${ID}?notice=created`,
    );
    api.mockImplementation(() => answer({ is: 'nothing' }));
    expect(await go(keepAction, { seen: 's1', more: 'yes' })).toBe('/?kept=nothing');
    expect(await go(keepAction, { seen: 's1', more: 'no' })).toBe('/onboarding?kept=nothing');
  });

  it.each([
    ['offer_changed', 'changed'],
    ['needs_title', 'title'],
    ['profile_limit', 'limit'],
    ['start_busy', 'busy'],
    ['something_else', 'unavailable'],
  ])('goes back with a reason on %s and keeps the cookie', async (code, why) => {
    api.mockImplementation(() => conflict(code));
    expect(await go(keepAction, { seen: 's1' })).toBe(`/keep?error=${why}`);
    expect(jar).not.toHaveBeenCalled();
  });

  it('asks the API nothing when the form does not say what was seen', async () => {
    expect(await go(keepAction, {})).toBe('/keep?error=changed');
    expect(api).not.toHaveBeenCalled();
  });

  it('T-869 AC 5: discard deletes, and a failure does not claim it did', async () => {
    api.mockImplementation(() => answer({ offer: null }));
    expect(await go(discardAction, { more: 'no' })).toBe('/onboarding?kept=discarded');
    expect(await go(discardAction, { more: 'yes' })).toBe('/?kept=discarded');
    expect(api.mock.calls[0]?.slice(0, 2)).toEqual(['DELETE', '/v1/guest-offer']);
    api.mockImplementation(() => conflict('start_busy'));
    expect(await go(discardAction, {})).toBe('/keep?error=busy');
  });

  it('picks a title by id only, through the start page’s own route', async () => {
    expect(await go(pickTitleAction, { titleId: 'nurse' })).toBe('/keep?error=title');
    expect(api).not.toHaveBeenCalled();
    api.mockImplementation(() => conflict('start_busy'));
    expect(await go(pickTitleAction, { titleId: ID })).toBe('/keep?error=busy');
    expect(api.mock.calls[0]).toMatchObject(['PUT', '/v1/start/facts', { set: { titles: [ID] } }]);
  });
});
