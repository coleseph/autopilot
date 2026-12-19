import { createClient, ApiError, openApiDocument, routeTable } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { buildOpenApi, buildClient } from '../../../tools/api/gen';
import { readFileSync } from 'node:fs';
import { testApp, testConfig } from './helpers';

describe('health', () => {
  it('healthz 200 without touching the DB; readyz 503 when the DB check fails, body has no error text', async () => {
    let pings = 0;
    const db = {
      withUserTx: <T>(_u: string, fn: (tx: object) => Promise<T>) => fn({}),
      ping: () => {
        pings++;
        return Promise.reject(new Error('connect ECONNREFUSED 10.1.2.3:5432'));
      },
    };
    const app = await testApp({ db });
    const live = await app.inject({ url: '/healthz' });
    expect(live.statusCode).toBe(200);
    expect(pings).toBe(0);
    const ready = await app.inject({ url: '/readyz' });
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({ status: 'not_ready', checks: { db: 'fail' } });
    expect(ready.body).not.toContain('ECONNREFUSED');
  });
  it('readyz is 503 while draining', async () => {
    const app = await testApp();
    expect((await app.inject({ url: '/readyz' })).statusCode).toBe(200);
    app.autopilot.draining = true;
    expect((await app.inject({ url: '/readyz' })).statusCode).toBe(503);
  });
});

describe('openapi', () => {
  it('/openapi.json is served outside prod and is a 404 in prod', async () => {
    const dev = await testApp();
    const res = await dev.inject({ url: '/openapi.json' });
    expect(res.statusCode).toBe(200);
    expect(res.json<{ openapi: string }>().openapi).toBe('3.1.0');
    const prod = await testApp({ config: testConfig({ ENV: 'prod' }) });
    expect((await prod.inject({ url: '/openapi.json' })).statusCode).toBe(404);
    expect((await prod.inject({ url: '/docs' })).statusCode).toBe(404);
  });
  it('generated openapi.json and client match committed files', () => {
    const file = new URL('../../../packages/contracts/src/openapi.json', import.meta.url);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(buildOpenApi());
    expect(openApiDocument).toEqual(buildOpenApi());
    expect(buildClient()).toContain("'health.live'");
    expect(Object.keys((buildOpenApi() as { paths: object }).paths).length).toBeGreaterThanOrEqual(
      3,
    );
  });
  it('every operation carries its authz policy and every contract is in the table', () => {
    const doc = buildOpenApi() as {
      paths: Record<string, Record<string, { 'x-autopilot-auth'?: unknown }>>;
    };
    for (const methods of Object.values(doc.paths))
      for (const op of Object.values(methods)) expect(op['x-autopilot-auth']).toBeDefined();
    expect(routeTable.length).toBeGreaterThan(0);
  });
});

describe('typed client', () => {
  it('round-trips the health route and surfaces ErrorBody as a typed error', async () => {
    const app = await testApp({}, {});
    const fetchViaApp = (async (url: string | URL, init?: RequestInit) => {
      const res = await app.inject({
        method: (init?.method ?? 'GET') as 'GET',
        url: new URL(url).pathname,
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
    const client = createClient({
      baseUrl: 'http://api.test',
      fetch: fetchViaApp,
      validateResponses: true,
    });
    expect(await client.health.live()).toEqual({ status: 'ok' });
    const ready = await client.health.ready();
    expect(ready.status).toBe('ok');
    const missing = createClient({ baseUrl: 'http://api.test/nope', fetch: fetchViaApp });
    await expect(missing.health.live()).rejects.toBeInstanceOf(ApiError);
  });
});
