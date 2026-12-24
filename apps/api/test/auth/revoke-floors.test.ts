/**
 * T-510 CO-8 part 3: bulk revocation floors. Web sessions signed in before `sessions` are invalid
 * even after a provider refresh (auth_time never moves on refresh); extension access tokens issued
 * before `pairings` stop at once, and a pairing created before it can no longer refresh. Sessions
 * and pairings made after the floor work. A failed floor read keeps the last known floors.
 */
import { createHash, randomBytes } from 'node:crypto';
import { COOKIE } from '../../src/auth/cookies';
import { describe, expect, it } from 'vitest';
import { createFloorGate, NO_FLOORS, type Floors } from '../../src/auth/not-before';
import { createPrincipalResolver } from '../../src/auth/principal';
import { createTestAuth } from '../auth-helpers';
import { demoRoutes, testApp } from '../helpers';
import { Jar, person, request, signInWithStepUp, type Stack } from './flow';

const b64u = (b: Buffer) => b.toString('base64url');

async function floorStack(): Promise<Stack & { setFloors: (f: Floors) => void }> {
  const base = createTestAuth();
  let floors: Floors = NO_FLOORS;
  const services = { ...base.services, floors: () => Promise.resolve(floors) };
  const auth = { ...base, services };
  const app = await testApp(
    { auth: services, principals: createPrincipalResolver(services) },
    { extraRoutes: demoRoutes },
  );
  return {
    app,
    auth,
    setFloors: (f) => {
      floors = f;
    },
  };
}

async function pair(stack: Stack, n: number) {
  const web = new Jar();
  await signInWithStepUp(stack, web, person(n));
  const verifier = b64u(randomBytes(32));
  const challenge = b64u(createHash('sha256').update(verifier).digest());
  const res = await request(stack, web, 'POST', '/v1/auth/extension/pair', {
    body: { codeChallenge: challenge, deviceLabel: 'Laptop' },
  });
  const { code } = res.json<{ code: string }>();
  const ex = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
    body: { code, codeVerifier: verifier },
  });
  return ex.json<{ accessToken: string; refreshToken: string }>();
}

const me = (stack: Stack, jar: Jar, bearer?: string) =>
  request(stack, jar, 'GET', '/v1/auth/me', bearer ? { bearer } : {});
const nowS = (stack: Stack) => Math.floor(stack.auth.now() / 1000);

describe('sessions floor', () => {
  it('signs out sessions from before the floor, also after a provider refresh', async () => {
    const stack = await floorStack();
    const old = new Jar();
    await signInWithStepUp(stack, old, person(1));
    expect((await me(stack, old)).statusCode).toBe(200);
    stack.auth.advance(60_000);
    stack.setFloors({ sessions: nowS(stack), pairings: null });
    // A refresh mints a new access token but keeps auth_time (WorkOS docs, reauthentication).
    for (const s of await stack.auth.provider.listSessions(person(1).idp))
      stack.auth.provider.refreshSession(s.sid);
    const res = await me(stack, old);
    expect(res.statusCode).toBe(401);
    // Every session cookie is cleared; the device cookie stays (T-510 CO-21 D7).
    expect([...old.cookies.keys()]).toEqual([COOKIE.device]);
    expect(stack.auth.audit.events.map((e) => e.name)).toContain('auth.session.revoked_floor');
    stack.auth.advance(1_000);
    const fresh = new Jar();
    await signInWithStepUp(stack, fresh, person(1));
    expect((await me(stack, fresh)).statusCode).toBe(200);
  });
});

describe('pairings floor', () => {
  it('stops old access tokens at once and refuses their refresh; new pairings work', async () => {
    const stack = await floorStack();
    const before = await pair(stack, 2);
    expect((await me(stack, new Jar(), before.accessToken)).statusCode).toBe(200);
    stack.auth.advance(5_000);
    stack.setFloors({ sessions: null, pairings: nowS(stack) });
    expect((await me(stack, new Jar(), before.accessToken)).statusCode).toBe(401);
    const refreshed = await request(stack, new Jar(), 'POST', '/v1/auth/extension/refresh', {
      body: { refreshToken: before.refreshToken },
    });
    expect(refreshed.statusCode).toBe(401);
    stack.auth.advance(1_000);
    const after = await pair(stack, 3);
    expect((await me(stack, new Jar(), after.accessToken)).statusCode).toBe(200);
    const ok = await request(stack, new Jar(), 'POST', '/v1/auth/extension/refresh', {
      body: { refreshToken: after.refreshToken },
    });
    expect(ok.statusCode).toBe(200);
  });
});

describe('createFloorGate', () => {
  it('caches for 15 s, keeps the last known floors on error, and refuses with none known', async () => {
    let t = 0;
    let fail = false;
    let calls = 0;
    const gate = createFloorGate(
      () => {
        calls += 1;
        return fail
          ? Promise.reject(new Error('db down'))
          : Promise.resolve({ sessions: new Date(5_000), pairings: null });
      },
      () => t,
    );
    expect(await gate()).toEqual({ sessions: 5, pairings: null });
    t = 10_000;
    await gate();
    expect(calls).toBe(1);
    t = 20_000;
    fail = true;
    expect(await gate()).toEqual({ sessions: 5, pairings: null });
    const cold = createFloorGate(
      () => Promise.reject(new Error('db down')),
      () => 0,
    );
    await expect(cold()).rejects.toThrow('unavailable');
  });
});
