import { describe, expect, it } from 'vitest';
import { createWorkOsSessions } from './provider-sessions.js';

describe('createWorkOsSessions', () => {
  it('lists the user’s sessions and revokes only the active ones', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const fetchFake = ((url: URL, init?: RequestInit) => {
      calls.push({
        url: url.pathname,
        method: init?.method ?? 'GET',
        ...(typeof init?.body === 'string' ? { body: init.body } : {}),
      });
      return Promise.resolve(
        url.pathname.endsWith('/sessions')
          ? Response.json({
              data: [
                { id: 'session_1', status: 'active' },
                { id: 'session_2', status: 'revoked' },
                { id: 'session_3' },
              ],
            })
          : Response.json({}),
      );
    }) as typeof fetch;
    const sessions = createWorkOsSessions({ apiKey: 'k', fetch: fetchFake });
    expect(await sessions.revokeAll('user_1')).toBe(2);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /user_management/users/user_1/sessions',
      'POST /user_management/sessions/revoke',
      'POST /user_management/sessions/revoke',
    ]);
    expect(calls.slice(1).map((c) => c.body)).toEqual([
      JSON.stringify({ session_id: 'session_1' }),
      JSON.stringify({ session_id: 'session_3' }),
    ]);
  });

  it('fails loudly when the provider refuses, so the caller can retry', async () => {
    const sessions = createWorkOsSessions({
      apiKey: 'k',
      fetch: () => Promise.resolve(new Response('no', { status: 500 })),
    });
    await expect(sessions.revokeAll('user_1')).rejects.toThrow('500');
  });
});
