import { defineContract, strict, Id } from '@autopilot/contracts';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../src/app';
import { defineRoute, RouteRegistrationError } from '../src/routing/defineRoute';
import { testDeps } from './helpers';

const ok = () => Promise.resolve({ ok: true as const });
const base = { method: 'GET', response: z.object({ ok: z.literal(true) }) } as const;
const reg = async (build: (app: FastifyInstance) => void) => {
  const app = await buildApp(testDeps(), { extraRoutes: build });
  await app.close();
};

describe('defineRoute registration rules', () => {
  it('rejects a route with no auth declaration', async () => {
    const c = { ...base, id: 'x.noauth', path: '/v1/x' } as unknown as Parameters<
      typeof defineRoute
    >[1];
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(/missing authz declaration/);
  });

  it('rejects a stepUp route that allows the extension audience (T-103 rule 8)', async () => {
    const c = defineContract({
      ...base,
      id: 'x.stepup',
      path: '/v1/x/step',
      auth: { kind: 'authenticated', audiences: ['web', 'extension'] },
      stepUp: true,
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(/web audience and otherwise only mobile/);
  });

  it('rejects owner route without ownership fn', async () => {
    const c = defineContract({
      ...base,
      id: 'x.owner',
      path: '/v1/x/:xId',
      params: strict({ xId: Id }),
      auth: { kind: 'owner', audiences: ['web'], resource: 'x', idParam: 'xId' },
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(/ownership function/);
  });

  it('rejects idParam missing from params', async () => {
    const c = defineContract({
      ...base,
      id: 'x.idparam',
      path: '/v1/x',
      auth: { kind: 'owner', audiences: ['web'], resource: 'x', idParam: 'xId' },
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { ownership: () => Promise.resolve(true), handler: ok });
      }),
    ).rejects.toThrow(/idParam/);
  });

  it('rejects public route outside allowlist', async () => {
    const c = defineContract({
      ...base,
      id: 'x.public',
      path: '/v1/open',
      auth: { kind: 'public' },
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(/allowlist/);
  });

  it('rejects sensitive field in query or params (snake and camel case)', async () => {
    const c = defineContract({
      ...base,
      id: 'x.sens',
      path: '/v1/x',
      query: strict({ legalName: z.string() }),
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(/sensitive field/);
  });

  it('rejects non-strict body schema', async () => {
    const c = defineContract({
      id: 'x.loose',
      method: 'POST',
      path: '/v1/x',
      body: z.object({ a: z.string() }),
      response: z.object({ ok: z.literal(true) }),
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(/not strict/);
  });

  it('rejects body on GET', async () => {
    const c = defineContract({
      ...base,
      id: 'x.getbody',
      path: '/v1/x',
      body: strict({ a: z.string() }),
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(/body on GET/);
  });

  it('rejects duplicate route id', async () => {
    const c = defineContract({
      ...base,
      id: 'x.dup',
      path: '/v1/x',
      auth: { kind: 'authenticated', audiences: ['web'] },
    });
    await expect(
      reg((a) => {
        defineRoute(a, c, { handler: ok });
        defineRoute(a, c, { handler: ok });
      }),
    ).rejects.toThrow(RouteRegistrationError);
  });

  it('onRoute hook rejects a route registered with app.get directly', async () => {
    await expect(reg((a) => void a.get('/v1/raw', () => ({ x: 1 })))).rejects.toThrow(
      /not registered through defineRoute/,
    );
  });
});
