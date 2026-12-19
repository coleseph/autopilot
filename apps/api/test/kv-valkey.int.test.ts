/**
 * T-709 against a real Valkey (VALKEY_URL; CI runs a service container). The KvStore contract,
 * three API instances sharing one store (pairing, revocation, rate limits: AC 1 to 3), an
 * unreachable store (AC 4) and the keys actually stored (AC 5).
 */
import { createHash, randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPrincipalResolver } from '../src/auth/principal';
import { KvUnavailableError, MemoryKv, STORED_KEY_RE } from '../src/auth/kv';
import { ValkeyKv, createValkeyKv } from '../src/auth/kv-valkey';
import type { KvStore } from '../src/auth/types';
import { createTestAuth } from './auth-helpers';
import { Jar, person, request, signInWithStepUp, type Stack } from './auth/flow';
import { demoRoutes, testApp } from './helpers';
import { describeKvContract } from './kv-contract';

const URL_ = process.env['VALKEY_URL'];
const SECRET = randomBytes(32);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const b64u = (b: Buffer) => b.toString('base64url');

describe.skipIf(URL_ === undefined)('T-709 shared store on Valkey', () => {
  const url = URL_ ?? '';
  const closers: (() => Promise<void>)[] = [];
  let raw: Redis;
  const shared = (): KvStore => {
    const s = createValkeyKv({ url, keySecret: SECRET });
    closers.push(s.close);
    return s.kv;
  };

  beforeAll(async () => {
    raw = new Redis(url);
    await raw.flushdb();
  });
  afterAll(async () => {
    for (const c of closers) await c();
    raw.disconnect();
  });

  describeKvContract('valkey', () => {
    const client = new Redis(url, { enableOfflineQueue: true });
    closers.push(() => {
      client.disconnect();
      return Promise.resolve();
    });
    return { kv: new ValkeyKv(client), wait: sleep };
  });

  /** Three API tasks: one user and pairing database (the shared fakes), one store each. */
  async function tasks(kvs: readonly KvStore[]): Promise<Stack[]> {
    const auth = createTestAuth();
    return Promise.all(
      kvs.map(async (kv) => {
        const services = { ...auth.services, kv };
        const app = await testApp(
          { auth: services, principals: createPrincipalResolver(services) },
          { extraRoutes: demoRoutes },
        );
        return { app, auth };
      }),
    );
  }

  async function startPairing(a: Stack) {
    const web = new Jar();
    await signInWithStepUp(a, web, person());
    const verifier = b64u(randomBytes(32));
    const res = await request(a, web, 'POST', '/v1/auth/extension/pair', {
      body: {
        codeChallenge: b64u(createHash('sha256').update(verifier).digest()),
        deviceLabel: 'Work laptop',
      },
    });
    expect(res.statusCode).toBe(200);
    return { web, verifier, code: res.json<{ code: string }>().code };
  }
  const exchange = (s: Stack, code: string, verifier: string) =>
    request(s, new Jar(), 'POST', '/v1/auth/extension/token', {
      body: { code, codeVerifier: verifier },
    });

  it('AC 1: pair on task A, exchange on task B; the code is single use across tasks', async () => {
    const [a, b, c] = await tasks([shared(), shared(), shared()]);
    if (!a || !b || !c) throw new Error('three tasks');
    const { code, verifier } = await startPairing(a);
    expect((await exchange(b, code, verifier)).statusCode).toBe(200);
    expect((await exchange(c, code, verifier)).statusCode).toBe(400);
    expect((await exchange(a, code, verifier)).statusCode).toBe(400);
  });

  it('control: with a store per task (the old MemoryKv), task B cannot see the code', async () => {
    const [a, b] = await tasks([new MemoryKv(), new MemoryKv()]);
    if (!a || !b) throw new Error('two tasks');
    const { code, verifier } = await startPairing(a);
    expect((await exchange(b, code, verifier)).statusCode).toBe(400);
  });

  it('AC 2: a device revoked on one task is denied on every task within 1 second', async () => {
    const [a, b, c] = await tasks([shared(), shared(), shared()]);
    if (!a || !b || !c) throw new Error('three tasks');
    const { web, code, verifier } = await startPairing(a);
    const tokens = (await exchange(a, code, verifier)).json<{ accessToken: string }>();
    const me = (s: Stack) =>
      request(s, new Jar(), 'GET', '/v1/auth/me', { bearer: tokens.accessToken });
    // Every task has seen the token, so each holds a cached "pairing is active" mark.
    for (const s of [a, b, c]) expect((await me(s)).statusCode).toBe(200);
    const list = await request(a, web, 'GET', '/v1/auth/devices');
    const [device] = list.json<{ items: { pairingId: string }[] }>().items;
    const t0 = Date.now();
    const del = await request(a, web, 'DELETE', `/v1/auth/devices/${device?.pairingId ?? ''}`);
    expect(del.statusCode).toBe(200);
    expect((await me(b)).statusCode).toBe(401);
    expect((await me(c)).statusCode).toBe(401);
    expect(Date.now() - t0).toBeLessThan(1_000);
  });

  it('AC 3: an auth route limit of 10 per minute holds at 10 across three tasks', async () => {
    await raw.flushdb(); // the earlier tests spent part of this minute's window
    const stacks = await tasks([shared(), shared(), shared()]);
    const codes: number[] = [];
    for (let i = 0; i < 15; i++) {
      const s = stacks[i % 3];
      if (!s) throw new Error('task');
      codes.push((await exchange(s, `bad-${String(i)}`, 'x'.repeat(43))).statusCode);
    }
    expect(codes.filter((c) => c !== 429)).toHaveLength(10);
    expect(codes.slice(10).every((c) => c === 429)).toBe(true);
  });

  it('AC 5: every key in the store is an HMAC, never an id, email or token', async () => {
    await raw.flushdb();
    const [a] = await tasks([shared()]);
    if (!a) throw new Error('task');
    // Pairing, a replayed code, a used token and the rate limits: every kind of key the API writes.
    const { code, verifier } = await startPairing(a);
    const tokens = (await exchange(a, code, verifier)).json<{ accessToken: string }>();
    await exchange(a, code, verifier);
    await request(a, new Jar(), 'GET', '/v1/auth/me', { bearer: tokens.accessToken });
    const keys = await raw.keys('*');
    expect(keys.length).toBeGreaterThan(4);
    for (const k of keys) expect(k).toMatch(STORED_KEY_RE);
  });

  it('AC 4: an unreachable store fails closed at once; auth routes are 503 and grant nothing', async () => {
    const dead = createValkeyKv({ url: 'redis://127.0.0.1:1', keySecret: SECRET });
    closers.push(dead.close);
    const t0 = Date.now();
    for (const op of [
      () => dead.kv.get('k'),
      () => dead.kv.set('k', 'v', 60),
      () => dead.kv.take('k'),
      () => dead.kv.incr('k', 60),
      () => dead.kv.hit('k', 1_000),
    ]) {
      await expect(op()).rejects.toBeInstanceOf(KvUnavailableError);
    }
    expect(Date.now() - t0).toBeLessThan(2_000);

    // Pair while the store is up, then lose it: nothing that needs auth state is granted.
    await raw.flushdb(); // AC 3 spent this minute's window for the token route
    const up = shared();
    const [a] = await tasks([up]);
    if (!a) throw new Error('task');
    const { code, verifier } = await startPairing(a);
    const tokens = (await exchange(a, code, verifier)).json<{ accessToken: string }>();
    const services = { ...a.auth.services, kv: dead.kv };
    const broken: Stack = {
      app: await testApp(
        { auth: services, principals: createPrincipalResolver(services) },
        { extraRoutes: demoRoutes },
      ),
      auth: a.auth,
    };
    const token = await exchange(broken, code, verifier);
    expect(token.statusCode).toBe(503);
    expect(token.json<{ error: { code: string } }>().error.code).toBe('unavailable');
    const me = await request(broken, new Jar(), 'GET', '/v1/auth/me', {
      bearer: tokens.accessToken,
    });
    expect(me.statusCode).toBe(503);
  });
});
