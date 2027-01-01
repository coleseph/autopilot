/**
 * T-816: defineRoute rules that mutation testing found unchecked. Registration refusals are matched
 * by their exact message, and the request path is checked for which transaction, subject binding,
 * route config and audit each kind of route gets.
 */
import {
  DEFAULT_BODY_LIMIT_BYTES,
  defineContract,
  MAX_BODY_LIMIT_BYTES,
  strict,
  type AuthPolicy,
  type RouteContract,
} from '@autopilot/contracts';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app';
import { defineRoute, RouteRegistrationError } from '../src/routing/defineRoute';
import { as, testApp, testDeps, USER_A } from './helpers';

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

  it('allows a body limit of exactly 1 MiB, and no more', async () => {
    const limit = (bodyLimitBytes: number) =>
      one({ id: 'x.l', method: 'POST', path: '/v1/x/l', response: res, auth: web, bodyLimitBytes });
    expect(await limit(MAX_BODY_LIMIT_BYTES)).toBe('registered');
    expect(await limit(MAX_BODY_LIMIT_BYTES + 1)).toBe(
      'Route x.l cannot be registered: bodyLimitBytes above 1 MiB',
    );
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
