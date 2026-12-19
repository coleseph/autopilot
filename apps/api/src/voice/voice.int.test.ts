/** T-209 voice profile API against real Postgres 16 (RLS, one row per user). Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testConfig } from '../../test/helpers';
import { buildApp } from '../app';
import { fakeProfiles } from '../../test/helpers';
import { createVoiceService } from './service';

const A = randomUUID();
const B = randomUUID();
const SAMPLE =
  "I'm a developer who loves small tools. I don't like long meetings! We shipped it in a week, and it's still running. " +
  "Honestly, I'd rather write code than slides. What did I learn? Ship early.";

describe.skipIf(DATABASE_URL === undefined)('T-209 voice profile (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const voice = createVoiceService();

  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = createDataAccess({ connectionString: url.href });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
    app = await buildApp({
      config: testConfig(),
      db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
      profiles: fakeProfiles,
      voice,
      logger: { error: () => undefined, info: () => undefined },
      principals: {
        resolve: (h) =>
          Promise.resolve(
            typeof h['x-test-user'] === 'string'
              ? {
                  userId: h['x-test-user'],
                  audience: 'web',
                  csrfToken: 'csrf-1',
                  authTime: Math.floor(Date.now() / 1000),
                }
              : null,
          ),
      },
    });
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('starts empty and lists the global banned phrases', async () => {
    const res = await call(A, 'GET', '/v1/voice');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{
      styleFeatures: unknown;
      userBannedPhrases: string[];
      globalBannedPhrases: string[];
    }>();
    expect(body.styleFeatures).toBeNull();
    expect(body.userBannedPhrases).toEqual([]);
    expect(body.globalBannedPhrases.length).toBeGreaterThan(5);
  });

  it('stores cleaned banned phrases and replaces them', async () => {
    let res = await call(A, 'PUT', '/v1/voice/banned-phrases', {
      phrases: [' Circle  Back ', 'circle back', 'Low-hanging fruit'],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ userBannedPhrases: string[] }>().userBannedPhrases).toEqual([
      'circle back',
      'low-hanging fruit',
    ]);
    res = await call(A, 'PUT', '/v1/voice/banned-phrases', { phrases: ['one'] });
    expect(res.json<{ userBannedPhrases: string[] }>().userBannedPhrases).toEqual(['one']);
  });

  it('rejects an over-long phrase with a 400', async () => {
    const res = await call(A, 'PUT', '/v1/voice/banned-phrases', { phrases: ['x'.repeat(120)] });
    expect(res.statusCode).toBe(400);
  });

  it('stores features, not text, and feeds the prompt context', async () => {
    const res = await call(A, 'PUT', '/v1/voice/samples', { samples: [SAMPLE] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json<{ styleFeatures: { sampleCount: number } }>().styleFeatures.sampleCount).toBe(
      1,
    );
    const stored = await tdb.pool.query<{ style_features: unknown; banned_phrases: string[] }>(
      'SELECT style_features, banned_phrases FROM voice_profile WHERE user_id = $1',
      [A],
    );
    expect(stored.rows).toHaveLength(1);
    expect(JSON.stringify(stored.rows[0]?.style_features)).not.toContain('developer');
    const ctx = await data.withUserTx(A, (tx) => voice.context(tx, A));
    expect(ctx.bannedPhrases).toContain('one');
    expect(ctx.bannedPhrases).toContain('synergy');
  });

  it('keeps one row per user and isolates users', async () => {
    await call(A, 'PUT', '/v1/voice/banned-phrases', { phrases: ['two'] });
    const rows = await tdb.pool.query('SELECT user_id FROM voice_profile WHERE user_id = $1', [A]);
    expect(rows.rowCount).toBe(1);
    const b = await call(B, 'GET', '/v1/voice');
    expect(b.json<{ userBannedPhrases: string[]; styleFeatures: unknown }>()).toMatchObject({
      userBannedPhrases: [],
      styleFeatures: null,
    });
  });

  it('clears features on delete and keeps the banned list', async () => {
    const res = await call(A, 'DELETE', '/v1/voice/samples');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ styleFeatures: unknown; userBannedPhrases: string[] }>();
    expect(body.styleFeatures).toBeNull();
    expect(body.userBannedPhrases).toEqual(['two']);
  });

  it('requires authentication', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/voice' });
    expect(res.statusCode).toBe(401);
  });
});
