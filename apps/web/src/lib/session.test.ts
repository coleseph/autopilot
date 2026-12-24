/**
 * T-801 (F-26): a rate limit or an outage on the session lookup must never send a signed-in person
 * to /login (and never grant access). The guard throws, the layout's error boundary shows a retry
 * state, and only a real "no session" redirects.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT:${to}`);
});
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('react', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  cache: <T>(fn: T) => fn,
}));
const lookup = vi.fn();
vi.mock('./api-session.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  fetchSession: () => lookup() as unknown,
}));
vi.mock('./server-api.js', () => ({
  serverDeps: () =>
    Promise.resolve({ apiOrigin: 'http://api.test', cookieHeader: '__Host-ap_s=1' }),
}));

import { SessionUnavailableError } from './api-session.js';
import { requireSession } from './session.js';

describe('requireSession', () => {
  beforeEach(() => {
    redirect.mockClear();
    lookup.mockReset();
    Reflect.deleteProperty(globalThis, Symbol.for('autopilot.web.sessionSource'));
  });

  it('returns the session', async () => {
    lookup.mockResolvedValue({ userId: 'u1', linkPending: false });
    await expect(requireSession()).resolves.toEqual({ userId: 'u1', linkPending: false });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('redirects to /login only when there is no session', async () => {
    lookup.mockResolvedValue(null);
    await expect(requireSession()).rejects.toThrow('NEXT_REDIRECT:/login');
  });

  it('throws, without redirecting, when the lookup is rate limited or the API is down', async () => {
    lookup.mockRejectedValue(new SessionUnavailableError('rate_limited'));
    await expect(requireSession()).rejects.toBeInstanceOf(SessionUnavailableError);
    expect(redirect).not.toHaveBeenCalled();
  });
});
