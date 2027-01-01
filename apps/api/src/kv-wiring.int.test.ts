/**
 * T-810: the shared KV store through the real composition root. Two composed API tasks share one
 * Valkey, so an auth-class limit holds across them; with the store down the fail-closed classes
 * (FAIL_CLOSED_CLASSES: auth, llm and the four employer classes) answer 503 while other
 * routes fall back to a local limit.
 * Needs DATABASE_URL and VALKEY_URL (CI runs both services).
 */
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from './app';
import { composeApi, type ComposedApi } from './compose';
import { loadBootConfig } from './config';
import { FAIL_CLOSED_CLASSES } from './routing/rate-limit-store';

const VALKEY_URL = process.env['VALKEY_URL'];
const k = (name: string) => `${name}-`.padEnd(40, 'k');

describe.skipIf(DATABASE_URL === undefined || VALKEY_URL === undefined)(
  'the API on the shared KV store (T-810)',
  () => {
    let tdb: TestDatabase;
    const composed: ComposedApi[] = [];
    const apps: FastifyInstance[] = [];

    async function task(
      kvUrl: string,
      principals?: ComposedApi['deps']['principals'],
    ): Promise<FastifyInstance> {
      const c = composeApi(
        loadBootConfig({
          ENV: 'test',
          DATABASE_URL: new URL(`/${tdb.name}`, DATABASE_URL).href,
          API_ORIGIN: 'http://localhost:8080',
          AUTH_PROVIDER: 'fake',
          AUTH_GRANT_KEY: k('grant'),
          AUTH_CSRF_KEY: k('csrf'),
          AUTH_CONTEXT_KEY: k('context'),
          AUTH_REFRESH_PEPPER: k('pepper'),
          AUTH_COUNTER_KEY: k('counter'),
          KV_URL: kvUrl,
          KV_KEY_SECRET: k('kv'),
          LOG_LEVEL: 'error',
        }),
      );
      composed.push(c);
      await c.ready;
      const app = await buildApp(principals === undefined ? c.deps : { ...c.deps, principals });
      await app.ready();
      apps.push(app);
      return app;
    }

    beforeAll(async () => {
      tdb = await createTestDatabase();
      const raw = new Redis(VALKEY_URL ?? '');
      await raw.flushdb();
      raw.disconnect();
    }, 60_000);
    afterAll(async () => {
      for (const a of apps) await a.close();
      for (const c of composed) await c.close();
      await tdb.drop();
    });

    it('two tasks share one auth limit: 10 a minute in all, not 10 each', async () => {
      const [a, b] = [await task(VALKEY_URL ?? ''), await task(VALKEY_URL ?? '')];
      const codes: number[] = [];
      for (let i = 0; i < 12; i++) {
        const app = i % 2 === 0 ? a : b;
        codes.push((await app.inject({ method: 'GET', url: '/v1/auth/sign-in' })).statusCode);
      }
      expect(codes.filter((c) => c === 429)).toHaveLength(2);
      expect(codes.slice(0, 10).every((c) => c !== 429)).toBe(true);
    });

    it('with the store down, auth and llm routes are 503 and other routes fall back', async () => {
      expect([...FAIL_CLOSED_CLASSES].sort()).toEqual([
        'auth',
        'employer_auth',
        'employer_invite',
        'employer_org',
        'employer_publish',
        'llm',
        // T-863: a visitor's model calls, and what bounds them, are never counted per task.
        'start',
        'start_clear',
        'start_message',
      ]);
      // Signed in: sign-in itself needs the store, so the caller is fixed for the llm route. The
      // rate limiter, its store and the classes are the composed ones.
      const signedIn = {
        resolve: () =>
          Promise.resolve({
            userId: '00000000-0000-4000-8000-0000000000aa',
            audience: 'web' as const,
            csrfToken: 'csrf-1',
          }),
      };
      const dead = await task('redis://127.0.0.1:1', signedIn);
      const t0 = Date.now();
      const auth = await dead.inject({ method: 'GET', url: '/v1/auth/sign-in' });
      expect(auth.statusCode).toBe(503);
      expect(auth.json<{ error: { code: string } }>().error.code).toBe('unavailable');
      const llm = await dead.inject({
        method: 'POST',
        url: '/v1/experience/imports',
        headers: { 'x-csrf-token': 'csrf-1' },
        payload: { fileId: '00000000-0000-4000-8000-000000000001' },
      });
      expect(llm.statusCode).toBe(503);
      // A default-class route falls back to the local limit and goes on to its handler.
      const other = await dead.inject({ method: 'GET', url: '/v1/applications' });
      expect(other.statusCode).not.toBe(503);
      expect(Date.now() - t0).toBeLessThan(5_000);
    });
  },
);
