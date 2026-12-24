/**
 * T-816: defineRoute rules that mutation testing found unchecked. Registration refusals are matched
 * by their exact message, and the request path is checked for which transaction, subject binding,
 * route config and audit each kind of route gets.
 */
import {
  DEFAULT_BODY_LIMIT_BYTES,
  defineContract,
  Id,
  MAX_BODY_LIMIT_BYTES,
  strict,
  type AuthPolicy,
  type RouteContract,
} from '@autopilot/contracts';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app';
import type { Database, Principal, PrincipalResolver } from '../src/deps';
import { defineRoute, RouteRegistrationError } from '../src/routing/defineRoute';
import { withSubject } from '../src/routing/subject';
import {
  as,
  errors,
  fakeBilling,
  R1,
  testApp,
  testDeps,
  USER_A,
  USER_B,
  warnings,
} from './helpers';

const ok = () => Promise.resolve({ ok: true as const });
const res = z.object({ ok: z.literal(true) });
const web: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

async function refusal(build: (app: FastifyInstance) => void): Promise<string> {
  try {
    const app = await buildApp(testDeps(), { extraRoutes: build });
    await app.close();
    return 'registered';
  } catch (err) {
    expect(err).toBeInstanceOf(RouteRegistrationError);
    expect((err as Error).name).toBe('RouteRegistrationError');
    return (err as Error).message;
  }
}
const one = (c: unknown, impl: Record<string, unknown> = { handler: ok }) =>
  refusal((a) => {
    defineRoute(a, c as RouteContract, impl as unknown as Parameters<typeof defineRoute>[2]);
  });

describe('registration refusals, exact (T-816 mutants)', () => {
  it('refuses an unknown auth kind as a missing declaration', async () => {
    expect(
      await one({
        id: 'x.k',
        method: 'GET',
        path: '/v1/x',
        response: res,
        auth: { kind: 'admin' },
      }),
    ).toBe('Route x.k cannot be registered: missing authz declaration');
  });

  it('allows step-up only on authenticated or owner routes for web, optionally with mobile', async () => {
    const step = (auth: unknown) =>
      one({ id: 'x.s', method: 'POST', path: '/v1/x/s', response: res, auth, stepUp: true });
    const msg =
      'Route x.s cannot be registered: stepUp routes must allow the web audience and otherwise only mobile';
    expect(await step({ kind: 'authenticated', audiences: ['mobile'] })).toBe(msg);
    expect(await step({ kind: 'authenticated', audiences: ['extension'] })).toBe(msg);
    expect(await step({ kind: 'authenticated', audiences: ['web', 'extension'] })).toBe(msg);
    expect(await step({ kind: 'authenticated', audiences: ['web', 'mobile', 'extension'] })).toBe(
      msg,
    );
    expect(await step({ kind: 'system', reason: 'r' })).toBe(msg);
    expect(await step({ kind: 'authenticated', audiences: ['web'] })).toBe('registered');
    expect(await step({ kind: 'authenticated', audiences: ['web', 'mobile'] })).toBe('registered');
    expect(await step({ kind: 'authenticated', audiences: ['mobile', 'web'] })).toBe('registered');
  });

  it('requires external bearer paths to be public', async () => {
    expect(
      await one({
        id: 'x.b',
        method: 'POST',
        path: '/v1/webhooks/gmail',
        response: res,
        auth: web,
      }),
    ).toBe('Route x.b cannot be registered: external bearer paths must be public');
  });

  it('requires the raw-body path to be a public POST with no body schema', async () => {
    const path = '/v1/webhooks/stripe';
    expect(await one({ id: 'x.r', method: 'POST', path, response: res, auth: web })).toBe(
      'Route x.r cannot be registered: raw-body paths must be public',
    );
    expect(
      await one({
        id: 'x.r',
        method: 'POST',
        path,
        response: res,
        auth: { kind: 'public' },
        body: strict({ a: z.string() }),
      }),
    ).toBe('Route x.r cannot be registered: raw-body paths take no body schema');
    expect(
      await one({ id: 'x.r', method: 'PUT', path, response: res, auth: { kind: 'public' } }),
    ).toBe('Route x.r cannot be registered: raw-body paths are POST only');
  });

  it('matches exact allowlist entries exactly, and only /* entries by prefix', async () => {
    const pub = (path: string) =>
      one({ id: 'x.p', method: 'GET', path, response: res, auth: { kind: 'public' } });
    expect(await pub('/healthzx')).toBe(
      'Route x.p cannot be registered: public route outside allowlist: /healthzx',
    );
    expect(await pub('/v1/optou')).toBe(
      'Route x.p cannot be registered: public route outside allowlist: /v1/optou',
    );
    expect(await pub('/v1/auth/new-thing')).toBe('registered');
  });

  it('refuses a body on DELETE as well as GET, and allows it on PUT', async () => {
    const body = strict({ a: z.string() });
    for (const method of ['GET', 'DELETE'])
      expect(
        await one({ id: 'x.d', method, path: '/v1/x/d', response: res, auth: web, body }),
      ).toBe('Route x.d cannot be registered: body on GET/DELETE');
    expect(
      await one({ id: 'x.d', method: 'PUT', path: '/v1/x/d', response: res, auth: web, body }),
    ).toBe('registered');
  });

  it('allows a body limit of exactly 1 MiB', async () => {
    expect(
      await one({
        id: 'x.l',
        method: 'POST',
        path: '/v1/x/l',
        response: res,
        auth: web,
        bodyLimitBytes: MAX_BODY_LIMIT_BYTES,
      }),
    ).toBe('registered');
  });

  it('refuses a repeated id on another path and a repeated method+path under another id', async () => {
    const c = defineContract({
      id: 'x.dup',
      method: 'GET',
      path: '/v1/x/dup',
      response: res,
      auth: web,
    });
    const msg = 'Route x.dup cannot be registered: duplicate route id or method+path';
    expect(
      await refusal((a) => {
        defineRoute(a, c, { handler: ok });
        defineRoute(a, { ...c, path: '/v1/x/dup2' }, { handler: ok });
      }),
    ).toBe(msg);
    expect(
      await refusal((a) => {
        defineRoute(a, c, { handler: ok });
        defineRoute(a, { ...c, id: 'x.dup2' }, { handler: ok });
      }),
    ).toBe('Route x.dup2 cannot be registered: duplicate route id or method+path');
    expect(
      await refusal((a) => {
        defineRoute(a, c, { handler: ok });
        defineRoute(a, { ...c, id: 'x.dup3', method: 'DELETE' }, { handler: ok });
      }),
    ).toBe('registered');
  });
});

describe('route config (T-816 mutants)', () => {
  it('sets the default body limit and rate limit, and turns rate limiting off only for "none"', async () => {
    const seen = new Map<string, RouteOptions>();
    const app = await buildApp(testDeps(), {
      extraRoutes: (a) => {
        a.addHook('onRoute', (r) => {
          if (typeof r.url === 'string' && r.url.startsWith('/v1/x/cfg')) seen.set(r.url, r);
        });
        defineRoute(
          a,
          defineContract({
            id: 'x.c1',
            method: 'GET',
            path: '/v1/x/cfg1',
            response: res,
            auth: web,
          }),
          { handler: ok },
        );
        defineRoute(
          a,
          defineContract({
            id: 'x.c2',
            method: 'GET',
            path: '/v1/x/cfg2',
            response: res,
            auth: web,
            rateLimit: 'none',
          }),
          { handler: ok },
        );
        defineRoute(
          a,
          defineContract({
            id: 'x.c3',
            method: 'GET',
            path: '/v1/x/cfg3',
            response: res,
            auth: web,
            rateLimit: 'auth',
          }),
          { handler: ok },
        );
      },
    });
    await app.ready();
    const cfg = (u: string) => seen.get(u)?.config as { rateLimit: unknown } | undefined;
    expect(seen.get('/v1/x/cfg1')?.bodyLimit).toBe(DEFAULT_BODY_LIMIT_BYTES);
    expect(cfg('/v1/x/cfg1')?.rateLimit).toMatchObject({ max: 300, timeWindow: '1 minute' });
    expect(cfg('/v1/x/cfg2')?.rateLimit).toBe(false);
    expect(cfg('/v1/x/cfg3')?.rateLimit).toMatchObject({ max: 10, timeWindow: '1 minute' });
    await app.close();
  });

  it('answers 400 "Request validation failed" for a body that fails its schema', async () => {
    const app = await testApp();
    const r = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: as(USER_A),
      payload: { name: 5 },
    });
    expect(r.statusCode).toBe(400);
    expect(r.body).toContain('Request validation failed');
  });
});

describe('transactions and subject binding by route kind (T-816 mutants)', () => {
  function recordingDb() {
    const calls: string[] = [];
    const db: Database = {
      withUserTx: async (u, fn) => {
        calls.push(`tx ${u}`);
        return fn({ tx: u });
      },
      ping: () => Promise.resolve(),
      markActive: (_tx, u) => {
        calls.push(`active ${u}`);
        return Promise.resolve();
      },
    };
    return { db, calls };
  }

  it('a public route runs outside any transaction and subject, even for a signed-in caller', async () => {
    const { db, calls } = recordingDb();
    const seen: unknown[] = [];
    const app = await testApp(
      { db },
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'auth.x',
              method: 'GET',
              path: '/v1/auth/x',
              response: res,
              auth: { kind: 'public' },
            }),
            {
              handler: async (ctx) => {
                seen.push(ctx.tx);
                // Not subject-bound: a nested subject for another user is allowed to start.
                await withSubject(USER_B, () => Promise.resolve());
                return { ok: true as const };
              },
            },
          );
        },
      },
    );
    expect((await app.inject({ url: '/v1/auth/x', headers: as(USER_A) })).statusCode).toBe(200);
    expect(seen).toEqual([null]);
    expect(calls).toEqual([]);
  });

  it('a signed-in authenticated route runs in the user transaction and marks a web caller active', async () => {
    const { db, calls } = recordingDb();
    const seen: unknown[] = [];
    const app = await testApp(
      { db },
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'x.t',
              method: 'GET',
              path: '/v1/x/t',
              response: res,
              auth: { kind: 'authenticated', audiences: ['web', 'extension'] },
            }),
            {
              handler: (ctx) => {
                seen.push(ctx.tx);
                return ok();
              },
            },
          );
        },
      },
    );
    expect((await app.inject({ url: '/v1/x/t', headers: as(USER_A) })).statusCode).toBe(200);
    expect(seen).toEqual([{ tx: USER_A }]);
    expect(calls).toEqual([`tx ${USER_A}`, `active ${USER_A}`]);
  });

  it('an externalIo owner route that fails ownership logs ownership_denied and never runs the handler', async () => {
    let ran = false;
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'x.io',
              method: 'GET',
              path: '/v1/x/io/:id',
              params: strict({ id: Id }),
              response: res,
              auth: { kind: 'owner', audiences: ['web'], resource: 'gadget', idParam: 'id' },
              externalIo: true,
            }),
            {
              ownership: (_tx, _p, id) => Promise.resolve(id !== R1),
              handler: () => {
                ran = true;
                return ok();
              },
            },
          );
        },
      },
    );
    warnings.length = 0;
    const r = await app.inject({ url: `/v1/x/io/${R1}`, headers: as(USER_A) });
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain('"Not found"');
    expect(ran).toBe(false);
    expect(warnings).toEqual([
      expect.objectContaining({
        event: 'authz.denied',
        code: 'ownership_denied',
        resourceKind: 'gadget',
        userId: USER_A,
      }),
    ]);
  });

  it('a foreign resource in a transaction route answers 404 "Not found"', async () => {
    const app = await testApp();
    const r = await app.inject({ url: `/v1/widgets/${R1}`, headers: as(USER_B) });
    expect(r.statusCode).toBe(404);
    expect(r.body).toContain('"Not found"');
  });

  it('an ordinary error is not logged as a subject mismatch', async () => {
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({ id: 'x.e', method: 'GET', path: '/v1/x/e', response: res, auth: web }),
            {
              handler: () => Promise.reject(new Error('boom')),
            },
          );
        },
      },
    );
    warnings.length = 0;
    expect((await app.inject({ url: '/v1/x/e', headers: as(USER_A) })).statusCode).toBe(500);
    expect(warnings.filter((w) => w['code'] === 'subject_mismatch')).toEqual([]);
  });
});

describe('pending deletion audit (T-816 mutants)', () => {
  function deletingResolver(
    audit: (p: Principal, ctx: { traceId: string }) => Promise<void>,
  ): PrincipalResolver {
    return {
      resolve: (h) =>
        Promise.resolve(
          typeof h['x-test-user'] === 'string'
            ? {
                userId: h['x-test-user'],
                audience: 'web',
                csrfToken: 'csrf-1',
                pendingDeletion: h['x-deleting'] === '1',
              }
            : null,
        ),
      pendingDeletionRefused: audit,
    };
  }

  it('audits a refused pending-deletion request once, with its trace id, and only that refusal', async () => {
    const audited: string[] = [];
    const app = await testApp({
      principals: deletingResolver((p, ctx) => {
        audited.push(`${p.userId} ${ctx.traceId.length}`);
        return Promise.resolve();
      }),
    });
    const refused = await app.inject({
      url: '/v1/widgets',
      headers: { ...as(USER_A), 'x-deleting': '1' },
    });
    expect(refused.statusCode).toBe(403);
    expect(refused.body).toContain('pending_deletion');
    expect(audited).toEqual([`${USER_A} 32`]);
    // Other refusals (no CSRF token) and allowed requests are not audited as deletion refusals.
    await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: { 'x-test-user': USER_A },
      payload: { name: 'a' },
    });
    await app.inject({ url: '/v1/widgets', headers: as(USER_A) });
    expect(audited).toHaveLength(1);
  });

  it('a failed audit write is logged and the answer stays 403 pending_deletion', async () => {
    errors.length = 0;
    const app = await testApp({
      principals: deletingResolver(() => Promise.reject(new Error('db down'))),
    });
    const r = await app.inject({
      url: '/v1/widgets',
      headers: { ...as(USER_A), 'x-deleting': '1' },
    });
    expect(r.statusCode).toBe(403);
    expect(r.body).toContain('pending_deletion');
    expect(errors).toContainEqual(expect.objectContaining({ err: expect.any(Error) as Error }));
  });

  it('a resolver without the audit hook still refuses', async () => {
    const resolver = deletingResolver(() => Promise.resolve());
    delete (resolver as { pendingDeletionRefused?: unknown }).pendingDeletionRefused;
    const app = await testApp({ principals: resolver });
    expect(
      (await app.inject({ url: '/v1/widgets', headers: { ...as(USER_A), 'x-deleting': '1' } }))
        .statusCode,
    ).toBe(403);
  });
});

describe('headers read as single values (T-816 mutants)', () => {
  it('refuses a repeated CSRF header and passes the extension version through', async () => {
    const versions: unknown[] = [];
    const app = await testApp(
      {},
      {
        extraRoutes: (a) => {
          defineRoute(
            a,
            defineContract({
              id: 'x.v',
              method: 'POST',
              path: '/v1/x/v',
              response: res,
              auth: { kind: 'authenticated', audiences: ['web', 'extension'] },
            }),
            {
              handler: (ctx) => {
                versions.push(ctx.extensionVersion);
                return ok();
              },
            },
          );
        },
      },
    );
    const twice = await app.inject({
      method: 'POST',
      url: '/v1/x/v',
      headers: { 'x-test-user': USER_A, 'x-csrf-token': ['csrf-1', 'csrf-1'] },
    });
    expect(twice.statusCode).toBe(403);
    const ext = { 'x-test-user': USER_A, 'x-test-audience': 'extension' };
    await app.inject({
      method: 'POST',
      url: '/v1/x/v',
      headers: { ...ext, 'x-autopilot-extension-version': '1.2.3' },
    });
    // Node joins a repeated header into one string, so the array branch never sees a request.
    expect(versions).toEqual(['1.2.3']);
  });
});

describe('raw-body route (T-816 mutants)', () => {
  it('hands the Stripe webhook the exact bytes and its signature, while other routes still parse JSON', async () => {
    const seen: [string | undefined, string | undefined][] = [];
    const app = await testApp({
      billing: {
        ...fakeBilling,
        receiveStripeEvent: (raw, sig) => {
          seen.push([raw?.toString('utf8'), sig]);
          return Promise.resolve();
        },
      },
    });
    const body = '{ "id":  "evt_1" }';
    const r = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/stripe',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=1,v1=abc' },
      payload: body,
    });
    expect(r.statusCode).toBeLessThan(300);
    expect(seen).toEqual([[body, 't=1,v1=abc']]);
    // Only JSON reaches the raw-body route: the route's own parser list replaces the defaults.
    const text = await app.inject({
      method: 'POST',
      url: '/v1/webhooks/stripe',
      headers: { 'content-type': 'text/plain', 'stripe-signature': 't=1,v1=abc' },
      payload: 'plain',
    });
    expect(text.statusCode).toBe(415);
    expect(seen).toHaveLength(1);
    const json = await app.inject({
      method: 'POST',
      url: '/v1/widgets',
      headers: as(USER_A),
      payload: { name: 'a' },
    });
    expect(json.statusCode).toBe(200);
  });
});
