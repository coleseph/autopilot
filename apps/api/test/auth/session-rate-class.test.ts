/**
 * T-801 (F-26): the session lookup has its own rate class, sized for browsing. The web server calls
 * GET /v1/auth/me for every page render and server action, so the credential class (10 a minute)
 * signed users out on the 11th lookup. Routes that create or change credentials keep that class.
 */
import { authMe, routeTable } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { Jar, makeStack, person, request, signIn } from './flow';

describe('T-801 session lookup rate class', () => {
  it('answers 120 lookups in a minute for a signed-in user, and still limits per user', async () => {
    const stack = await makeStack();
    const a = new Jar();
    await signIn(stack, a, person(1), 'passkey');
    for (let i = 1; i <= 120; i++) {
      const res = await request(stack, a, 'GET', '/v1/auth/me');
      expect(res.statusCode, `lookup ${String(i)}`).toBe(200);
    }
    // A runaway client is still stopped: the class is generous, not unlimited.
    let limited = 0;
    for (let i = 0; i < 600; i++) {
      if ((await request(stack, a, 'GET', '/v1/auth/me')).statusCode === 429) limited += 1;
    }
    expect(limited).toBeGreaterThan(0);
    // Another user is unaffected by the first user's lookups.
    const b = new Jar();
    await signIn(stack, b, person(2), 'passkey');
    expect((await request(stack, b, 'GET', '/v1/auth/me')).statusCode).toBe(200);
  });

  it('pins the rate class of every /v1/auth route: only the lookup is browsing-sized', () => {
    const auth = routeTable.filter((c) => c.path.startsWith('/v1/auth/'));
    expect(auth.length).toBeGreaterThan(5);
    const classes = Object.fromEntries(
      auth.map((c) => [
        `${c.method} ${c.path}`,
        (c as { rateLimit?: string }).rateLimit ?? 'default',
      ]),
    );
    expect(classes[`${authMe.method} ${authMe.path}`]).toBe('session');
    // Everything that creates or changes a credential or a session keeps the 10 a minute class.
    const changing = auth.filter((c) => c.method !== 'GET');
    expect(changing.length).toBeGreaterThan(5);
    expect(
      changing.filter((c) => (c as { rateLimit?: string }).rateLimit !== 'auth').map((c) => c.id),
    ).toEqual([]);
    // The reads other than the lookup are the sign-in and callback starts (auth) or plain lists.
    const reads = Object.entries(classes).filter(
      ([k]) => k.startsWith('GET ') && k !== `${authMe.method} ${authMe.path}`,
    );
    expect(reads.filter(([, v]) => v !== 'auth' && v !== 'default')).toEqual([]);
  });
});
