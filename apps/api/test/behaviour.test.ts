import { describe, expect, it } from 'vitest';
import {
  as,
  errors,
  R1,
  testApp,
  testConfig,
  USER_A,
  USER_B,
  warnings,
  widgetsCreate,
} from './helpers';
import { defineRoute } from '../src/routing/defineRoute';
import { defineContract, Id, strict } from '@autopilot/contracts';
import { z } from 'zod';

describe('limits (AC 3)', () => {
  it('64 KiB + 1 body returns 413 payload_too_large', async () => {
    const app = await testApp();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { ...as(USER_A), 'content-type': 'application/json' },
      payload: JSON.stringify({ name: 'x'.repeat(64 * 1024 + 1) }),
    });
    expect(res.statusCode).toBe(413);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('payload_too_large');
  });

  it('per-route override above 1 MiB is rejected at registration', async () => {
    const big = defineContract({
      ...widgetsCreate,
      id: 'w.big',
      path: '/v1/big',
      bodyLimitBytes: 2 * 1024 * 1024,
    });
    await expect(
      testApp(
        {},
        {
          extraRoutes: (a) => {
            defineRoute(a, big, { handler: () => Promise.resolve({ id: R1, name: 'x' }) });
          },
        },
      ),
    ).rejects.toThrow(/1 MiB/);
  });

  it('non-JSON content type returns 415', async () => {
    const app = await testApp();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { ...as(USER_A), 'content-type': 'text/plain' },
      payload: 'hi',
    });
    expect(res.statusCode).toBe(415);
    expect(res.json<{ error: { code: string } }>().error.code).toBe('unsupported_media_type');
  });
});

describe('schemas (S2)', () => {
  it('unknown request key returns 400 without echoing input', async () => {
    const app = await testApp();
    const res = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: as(USER_A),
      payload: { name: 'a', admin: 'SECRET' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain('SECRET');
  });
  it('empty body on POST with a body schema returns 400', async () => {
    const app = await testApp();
    const res = await app.inject({ method: 'POST', url: '/v1/widgets', headers: as(USER_A) });
    expect(res.statusCode).toBe(400);
  });
  it('undeclared response field is stripped', async () => {
    const app = await testApp();
    const res = await app.inject({ url: `/v1/widgets/${R1}`, headers: as(USER_A) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ id: R1, name: 'w' });
  });
  it('malformed path id returns 400 before ownership runs', async () => {
    const app = await testApp();
    const res = await app.inject({ url: '/v1/widgets/not-a-uuid', headers: as(USER_A) });
    expect(res.statusCode).toBe(400);
  });
});

describe('query (S4)', () => {
  it('duplicate scalar query param returns 400', async () => {
    const q = defineContract({
      id: 'q.list',
      method: 'GET',
      path: '/v1/q',
      query: (await import('@autopilot/contracts')).strict({
        tag: z.string().optional(),
        ids: (await import('@autopilot/contracts')).queryArray(z.string()).optional(),
      }),
      response: z.object({ n: z.number() }),
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(a, q, { handler: (c) => Promise.resolve({ n: c.query.ids?.length ?? 0 }) });
        },
      },
    );
    expect((await app.inject({ url: '/v1/q?tag=a&tag=b', headers: as(USER_A) })).statusCode).toBe(
      400,
    );
    const ok = await app.inject({ url: '/v1/q?ids=a&ids=b&ids=c', headers: as(USER_A) });
    expect(ok.json()).toEqual({ n: 3 });
    expect((await app.inject({ url: '/v1/q?ids=a', headers: as(USER_A) })).json()).toEqual({
      n: 1,
    });
  });
});

describe('headers, methods, errors', () => {
  it('every response has the security headers, errors included', async () => {
    const app = await testApp();
    for (const res of [
      await app.inject({ url: '/healthz' }),
      await app.inject({ url: '/nope' }),
      await app.inject({ url: '/v1/widgets' }),
    ]) {
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
      expect(res.headers['content-security-policy']).toContain("default-src 'none'");
      expect(res.headers['x-powered-by']).toBeUndefined();
    }
  });
  it('HSTS only in prod', async () => {
    const prod = await testApp({ config: testConfig({ ENV: 'prod' }) });
    expect((await prod.inject({ url: '/healthz' })).headers['strict-transport-security']).toContain(
      'max-age=',
    );
    const dev = await testApp();
    expect(
      (await dev.inject({ url: '/healthz' })).headers['strict-transport-security'],
    ).toBeUndefined();
  });
  it('TRACE returns 405', async () => {
    const app = await testApp();
    const res = await app.inject({ method: 'TRACE' as 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(405);
  });
  it('HEAD inherits GET auth', async () => {
    const app = await testApp();
    expect((await app.inject({ method: 'HEAD', url: `/v1/widgets/${R1}` })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: 'HEAD', url: `/v1/widgets/${R1}`, headers: as(USER_B) }))
        .statusCode,
    ).toBe(404);
  });
  it('trailing slash and case are strict', async () => {
    const app = await testApp();
    expect((await app.inject({ url: '/healthz/' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/HEALTHZ' })).statusCode).toBe(404);
  });
  it('thrown Error returns 500 with generic message and traceId, no stack', async () => {
    const boom = defineContract({
      id: 'x.boom',
      method: 'GET',
      path: '/v1/boom',
      response: z.object({}),
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(a, boom, {
            handler: () => Promise.reject(new Error('db password is hunter2')),
          });
        },
      },
    );
    const res = await app.inject({ url: '/v1/boom', headers: as(USER_A) });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('hunter2');
    expect(res.body).not.toContain('at ');
    const body = res.json<{ error: { code: string; traceId: string } }>();
    expect(body.error.code).toBe('internal');
    expect(body.error.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(errors.length).toBeGreaterThan(0);
  });
  it('ownership function that throws returns 500 and never reaches the handler', async () => {
    let reached = false;
    const c = defineContract({
      id: 'x.own',
      method: 'GET',
      path: '/v1/own/:oid',
      params: (await import('@autopilot/contracts')).strict({
        oid: (await import('@autopilot/contracts')).Id,
      }),
      response: z.object({}),
      auth: { kind: 'owner', audiences: ['web'], resource: 'o', idParam: 'oid' },
    });
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(a, c, {
            ownership: () => Promise.reject(new Error('x')),
            handler: () => {
              reached = true;
              return Promise.resolve({});
            },
          });
        },
      },
    );
    expect((await app.inject({ url: `/v1/own/${R1}`, headers: as(USER_A) })).statusCode).toBe(500);
    expect(reached).toBe(false);
  });
});

describe('request id and proxy', () => {
  it('inbound traceparent is used; client x-request-id ignored', async () => {
    const app = await testApp();
    const trace = 'a'.repeat(32);
    const res = await app.inject({
      url: '/healthz',
      headers: { traceparent: `00-${trace}-${'b'.repeat(16)}-01`, 'x-request-id': 'evil' },
    });
    expect(res.headers['x-request-id']).toBe(trace);
    const res2 = await app.inject({ url: '/healthz', headers: { 'x-request-id': 'evil' } });
    expect(res2.headers['x-request-id']).not.toBe('evil');
  });
  it('with 1 hop, a spoofed first X-Forwarded-For hop is ignored', async () => {
    const app = await testApp({ config: testConfig({ TRUST_PROXY_HOPS: '1' }) });
    const res = await app.inject({
      url: '/v1/auth/ping',
      remoteAddress: '10.0.0.1',
      headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.5' },
    });
    expect(res.json()).toEqual({ ip: '203.0.113.5' });
    const none = await testApp();
    const r2 = await none.inject({
      url: '/v1/auth/ping',
      remoteAddress: '10.0.0.1',
      headers: { 'x-forwarded-for': '6.6.6.6' },
    });
    expect(r2.json()).toEqual({ ip: '10.0.0.1' });
  });
  it('rate limit keys by user, so one user cannot exhaust another', async () => {
    const c = defineContract({
      id: 'x.rl',
      method: 'GET',
      path: '/v1/rl',
      response: z.object({}),
      auth: { kind: 'authenticated', audiences: ['web'] },
      rateLimit: 'auth',
    });
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(a, c, { handler: () => Promise.resolve({}) });
        },
      },
    );
    for (let i = 0; i < 10; i++)
      expect((await app.inject({ url: '/v1/rl', headers: as(USER_A) })).statusCode).toBe(200);
    const limited = await app.inject({ url: '/v1/rl', headers: as(USER_A) });
    expect(limited.statusCode).toBe(429);
    expect(limited.json<{ error: { code: string } }>().error.code).toBe('rate_limited');
    expect((await app.inject({ url: '/v1/rl', headers: as(USER_B) })).statusCode).toBe(200);
  });
});

describe('CSRF and step-up', () => {
  it('web POST without matching csrf token is 403; extension is exempt', async () => {
    const app = await testApp();
    const no = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { 'x-test-user': USER_A },
      payload: { name: 'a' },
    });
    expect(no.statusCode).toBe(403);
    const ext = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { 'x-test-user': USER_A, 'x-test-audience': 'extension' },
      payload: { name: 'a' },
    });
    expect(ext.statusCode).toBe(200);
  });
  it('step-up route is 403 step_up_required when auth is stale', async () => {
    const c = defineContract({
      id: 'x.step',
      method: 'GET',
      path: '/v1/step',
      response: z.object({}),
      auth: { kind: 'authenticated', audiences: ['web'] },
      stepUp: true,
    });
    const stale = {
      resolve: () => Promise.resolve({ userId: USER_A, audience: 'web' as const, authTime: 1 }),
    };
    const app = await testApp(
      { principals: stale },
      {
        extraRoutes: (a) => {
          defineRoute(a, c, { handler: () => Promise.resolve({}) });
        },
      },
    );
    const res = await app.inject({ url: '/v1/step' });
    expect(res.json<{ error: { code: string } }>().error.code).toBe('step_up_required');
  });
});

describe('CORS', () => {
  it('only allowlisted origins; credentials for web origin only', async () => {
    const app = await testApp();
    const web = await app.inject({ url: '/healthz', headers: { origin: 'http://localhost:3000' } });
    expect(web.headers['access-control-allow-origin']).toBe('http://localhost:3000');
    expect(web.headers['access-control-allow-credentials']).toBe('true');
    const evil = await app.inject({ url: '/healthz', headers: { origin: 'https://evil.example' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    expect(evil.headers['access-control-allow-credentials']).toBeUndefined();
  });
});

describe('externalIo routes', () => {
  it('run the handler after the ownership transaction has closed (no I/O in a DB tx)', async () => {
    let inTx = false;
    const seen: boolean[] = [];
    const db = {
      withUserTx: async <T>(_u: string, fn: (tx: object) => Promise<T>) => {
        inTx = true;
        try {
          return await fn({});
        } finally {
          inTx = false;
        }
      },
      ping: () => Promise.resolve(),
    };
    const c = defineContract({
      id: 'x.io',
      method: 'GET',
      path: '/v1/io/:id',
      params: strict({ id: Id }),
      response: z.object({}),
      auth: { kind: 'owner', audiences: ['web'], resource: 'x', idParam: 'id' },
      externalIo: true,
    });
    const app = await testApp(
      { db },
      {
        extraRoutes: (a) => {
          defineRoute(a, c, {
            ownership: () => Promise.resolve(true),
            handler: () => {
              seen.push(inTx);
              return Promise.resolve({});
            },
          });
        },
      },
    );
    expect((await app.inject({ url: `/v1/io/${R1}`, headers: as(USER_A) })).statusCode).toBe(200);
    expect(seen).toEqual([false]);
    const denied = await testApp(
      { db },
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            { ...c, id: 'x.io2' },
            { ownership: () => Promise.resolve(false), handler: () => Promise.resolve({}) },
          );
        },
      },
    );
    expect((await denied.inject({ url: `/v1/io/${R1}`, headers: as(USER_A) })).statusCode).toBe(
      404,
    );
  });
});

describe('security event logging (ASVS V16.3)', () => {
  it('T-510: test for ASVS V16.3.2 a failed authorization is logged with route, actor and trace id', async () => {
    const app = await testApp();
    warnings.length = 0;
    const anon = await app.inject({ url: `/v1/widgets/${R1}` });
    expect(anon.statusCode).toBe(401);
    const bad = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { 'x-test-user': USER_A },
      payload: { name: 'a' },
    });
    expect(bad.statusCode).toBe(403); // web POST without the CSRF token
    const denied = warnings.filter((w) => w['event'] === 'authz.denied');
    expect(denied).toHaveLength(2);
    expect(denied[0]).toMatchObject({ code: 'unauthenticated', route: '/v1/widgets/:widgetId' });
    expect(denied[0]).not.toHaveProperty('userId');
    expect(denied[1]).toMatchObject({ code: 'forbidden', userId: USER_A, audience: 'web' });
    expect(String(denied[1]?.['traceId'])).toMatch(/^[0-9a-f]{32}$/);
    // The route pattern is logged, never the raw URL with its ids.
    expect(JSON.stringify(denied)).not.toContain(R1);
  });

  it('T-510: test for ASVS V16.3.2 an ownership failure is logged as ownership_denied while the 404 stays identical', async () => {
    const app = await testApp();
    const OTHER = '00000000-0000-4000-8000-0000000000ff';
    warnings.length = 0;
    const foreign = await app.inject({ url: `/v1/widgets/${R1}`, headers: as(USER_B) });
    const missing = await app.inject({ url: `/v1/widgets/${OTHER}`, headers: as(USER_B) });
    expect(foreign.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    const strip = (b: string) => b.replace(/"traceId":"[0-9a-f]+"/, '');
    expect(strip(foreign.body)).toBe(strip(missing.body));
    // The ownership hook cannot tell a foreign resource from a missing one, so both are logged.
    const denied = warnings.filter((w) => w['code'] === 'ownership_denied');
    expect(denied).toHaveLength(2);
    expect(denied[0]).toMatchObject({
      event: 'authz.denied',
      route: '/v1/widgets/:widgetId',
      resourceKind: expect.any(String) as string,
      userId: USER_B,
      audience: 'web',
    });
    expect(JSON.stringify(denied)).not.toContain(R1);
    // An owner reading their own resource logs nothing.
    warnings.length = 0;
    expect((await app.inject({ url: `/v1/widgets/${R1}`, headers: as(USER_A) })).statusCode).toBe(
      200,
    );
    expect(warnings).toHaveLength(0);
  });

  it('T-510: test for ASVS V16.3.3 input validation bypass attempts are logged without their content', async () => {
    const app = await testApp();
    warnings.length = 0;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: as(USER_A),
      payload: { name: 'a', admin: 'SECRET' },
    });
    expect(res.statusCode).toBe(400);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ event: 'control.bypass_attempt', code: 'invalid_request' });
    expect(JSON.stringify(warnings)).not.toContain('SECRET');
  });

  it('T-510: test for ASVS V16.3.4 an unexpected error is logged server-side with its trace id', async () => {
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'x.boom4',
              method: 'GET',
              path: '/v1/boom4',
              response: z.object({}),
              auth: { kind: 'authenticated', audiences: ['web'] },
            }),
            { handler: () => Promise.reject(new Error('backend exploded')) },
          );
        },
      },
    );
    errors.length = 0;
    const res = await app.inject({ url: '/v1/boom4', headers: as(USER_A) });
    expect(res.statusCode).toBe(500);
    const logged = errors[0] as { traceId?: string };
    expect(logged.traceId).toBe(res.json<{ error: { traceId: string } }>().error.traceId);
  });
});

describe('last active (T-705 D6)', () => {
  const recording = () => {
    const calls: string[] = [];
    return {
      calls,
      db: {
        withUserTx: async <T>(_u: string, fn: (tx: object) => Promise<T>) => fn({}),
        ping: () => Promise.resolve(),
        markActive: (_tx: object, userId: string) => {
          calls.push(userId);
          return Promise.resolve();
        },
      },
    };
  };

  it('marks a signed-in web request active, in its transaction', async () => {
    const r = recording();
    const app = await testApp({ db: r.db });
    const res = await app.inject({ method: 'GET', url: '/v1/widgets', headers: as(USER_A) });
    expect(res.statusCode).toBe(200);
    expect(r.calls).toEqual([USER_A]);
  });

  it('T-906: marks a signed-in phone request active too', async () => {
    const r = recording();
    const app = await testApp({ db: r.db });
    const res = await app.inject({
      method: 'GET',
      url: `/v1/widgets/${R1}`,
      headers: as(USER_A, { 'x-test-audience': 'mobile' }),
    });
    expect(res.statusCode).toBe(200);
    expect(r.calls).toEqual([USER_A]);
  });

  it('does not mark extension, anonymous or refused requests', async () => {
    const r = recording();
    const app = await testApp({ db: r.db });
    await app.inject({
      method: 'GET',
      url: `/v1/widgets/${R1}`,
      headers: as(USER_A, { 'x-test-audience': 'extension' }),
    });
    await app.inject({ method: 'GET', url: '/v1/widgets' });
    // Owned by A: B's request is refused before the handler, and the stamp is not written.
    await app.inject({ method: 'GET', url: `/v1/widgets/${R1}`, headers: as(USER_B) });
    expect(r.calls).toEqual([]);
  });
});
