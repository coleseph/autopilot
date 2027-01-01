/** T-863 D9: what makes a route a guest route, who it thinks is calling, and what its handler gets. */
import {
  type AuthPolicy,
  defineContract,
  type RouteContract,
  startGet,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { enforceAuthn } from '../src/routing/authz';
import { defineRoute, type HandlerContext } from '../src/routing/defineRoute';
import { guestCaller } from '../src/routing/guest';
import { okDb, testApp, USER_A } from './helpers';

describe('T-863 D9 who a guest route thinks is calling', () => {
  const token = 'a'.repeat(43);
  it('takes the address only from the web, and one IPv6 /64 is one address', () => {
    const at = (ip: string | null, source: 'assertion' | 'proxy') =>
      guestCaller(token, { ip, ua: '', source }).address;
    expect(at('198.51.100.20', 'proxy')).toBeNull();
    expect(at(null, 'assertion')).toBeNull();
    expect(at('198.51.100.20', 'assertion')).not.toBeNull();
    expect(at('2001:db8:1:2::1', 'assertion')).toBe(at('2001:db8:1:2:ffff::9', 'assertion'));
  });
  it('takes only a cookie of the shape the server issues', () => {
    const of = (v: string | undefined) =>
      guestCaller(v, { ip: null, ua: '', source: 'proxy' }).token;
    expect([of(token), of(undefined), of(`${token}a`), of('a:b'.padEnd(43, 'c'))]).toEqual([
      token,
      null,
      null,
      null,
    ]);
  });
});

describe('T-863 D9 a guest route can only be a guest route', () => {
  const base = {
    id: 'start.x',
    method: 'GET',
    path: '/v1/start/x',
    response: z.object({}),
    auth: { kind: 'guest' },
    rateLimit: 'start',
  } as const satisfies RouteContract;
  const register = async (contract: RouteContract) => {
    try {
      await testApp(
        {},
        {
          extraRoutes: (app) => {
            defineRoute(app, contract, { handler: () => Promise.resolve({}) });
          },
        },
      );
      return 'ok';
    } catch (err) {
      return (err as Error).message;
    }
  };
  it('refuses another path, another rate class, audiences and step-up', async () => {
    expect(await register(base)).toBe('ok');
    expect(await register({ ...base, path: '/v1/other' })).toMatch(/live under \/v1\/start/);
    expect(await register({ ...base, path: '/v1/started' })).toMatch(/live under \/v1\/start/);
    expect(await register({ ...base, rateLimit: 'default' })).toMatch(/go together/);
    expect(await register({ ...base, stepUp: true })).toMatch(/stepUp/);
    expect(
      await register({ ...base, auth: { kind: 'guest', audiences: ['web'] } as never }),
    ).toMatch(/no audiences/);
    const signedIn: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
    expect(await register({ ...base, auth: signedIn })).toMatch(/go together/);
    expect(await register({ ...base, auth: signedIn, rateLimit: 'default' })).toMatch(/live under/);
    expect(() =>
      defineContract({ ...base, auth: { kind: 'guest', audiences: ['web'] } as never }),
    ).toThrow(/takes no audiences/);
  });
});

describe('T-863 D9 what a guest handler gets', () => {
  const contract = defineContract({
    id: 'start.probe',
    method: 'GET',
    path: '/v1/start/probe',
    response: z.object({}),
    auth: { kind: 'guest' },
    rateLimit: 'start',
  });
  it('is the visitor, and never the user, their transaction or their cookies, whoever is signed in', async () => {
    let seen: HandlerContext<typeof contract> | null = null;
    let opened = 0;
    const app = await testApp(
      {
        db: {
          ...okDb,
          withUserTx: (u, fn) => {
            opened += 1;
            return okDb.withUserTx(u, fn);
          },
        },
      },
      {
        extraRoutes: (a) => {
          defineRoute(a, contract, {
            handler: (c) => {
              seen = c;
              return Promise.resolve({});
            },
          });
        },
      },
    );
    const token = 'b'.repeat(43);
    const res = await app.inject({
      url: '/v1/start/probe',
      headers: { 'x-test-user': USER_A, cookie: `__Host-ap_start=${token}; __Host-ap_session=s` },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(seen).toMatchObject({ principal: null, tx: null, cookies: {}, guest: { token } });
    expect(opened).toBe(0);
  });

  it('needs no sign-in, and an account that is being deleted changes nothing', () => {
    const closing = { userId: USER_A, audience: 'web' as const, pendingDeletion: true };
    for (const p of [null, closing])
      expect(() => {
        enforceAuthn(startGet, p, 'GET', undefined, 0);
      }).not.toThrow();
  });

  it('is null on every other route', async () => {
    let guest: unknown = 'unset';
    const other = defineContract({
      id: 'widgets.probe',
      method: 'GET',
      path: `/v1/widgets/probe`,
      response: z.object({}),
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(a, other, {
            handler: (c) => {
              guest = c.guest;
              return Promise.resolve({});
            },
          });
        },
      },
    );
    const cookie = `__Host-ap_start=${'b'.repeat(43)}`;
    const headers = { 'x-test-user': USER_A, cookie };
    expect((await app.inject({ url: '/v1/widgets/probe', headers })).statusCode).toBe(200);
    expect(guest).toBeNull();
  });
});
