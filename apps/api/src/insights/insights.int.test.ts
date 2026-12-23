/** T-724 insights API against real Postgres 16. Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createInsightsService } from './service';

const A = randomUUID();
const B = randomUUID();

const group = (label: string, n: number, k: number) => ({
  label,
  n,
  k,
  mean: (k + 1) / (n + 2),
  lo: 0.1,
  hi: 0.6,
});

describe.skipIf(DATABASE_URL === undefined)('T-724 insights (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const ids: Record<string, string> = {};
  const call = (user: string, method: string, url: string) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
    });

  const insert = async (user: string, ruleKey: string, better: number, worse: number) => {
    const r = await tdb.pool.query<{ id: string }>(
      `INSERT INTO recommendations (user_id, rule_key, status, payload, stats_payload, narrative)
       VALUES ($1, $2, 'new', $3, $4, 'Narrative') RETURNING id`,
      [
        user,
        ruleKey,
        JSON.stringify({ kind: 'attach_cover_letter' }),
        JSON.stringify({
          better: group('with a cover letter', better, 12),
          worse: group('without a cover letter', worse, 3),
          confidence: 0.95,
        }),
      ],
    );
    return r.rows[0]?.id ?? '';
  };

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
    ids.shown = await insert(A, 'cover_letter', 30, 25);
    ids.small = await insert(A, 'apply_early', 30, 19);
    ids.other = await insert(B, 'cover_letter', 40, 40);
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        insights: createInsightsService(),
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
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('lists only suggestions that meet the minimum on both sides, with their evidence (AC 2)', async () => {
    const res = await call(A, 'GET', '/v1/insights');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{
      minSample: number;
      totals: { submitted: number };
      items: { id: string; better: { n: number }; worse: { n: number } }[];
    }>();
    expect(body.minSample).toBe(20);
    expect(body.totals.submitted).toBe(0);
    expect(body.items.map((i) => i.id)).toEqual([ids.shown]);
    expect(body.items[0]?.better.n).toBeGreaterThanOrEqual(20);
    expect(body.items[0]?.worse.n).toBeGreaterThanOrEqual(20);
  });

  it("never shows or changes another user's suggestion", async () => {
    const list = await call(B, 'GET', '/v1/insights');
    expect(list.json<{ items: { id: string }[] }>().items.map((i) => i.id)).toEqual([ids.other]);
    const res = await call(A, 'POST', `/v1/insights/${ids.other}/accept`);
    expect(res.statusCode).toBe(404);
    const still = await tdb.pool.query('SELECT status FROM recommendations WHERE id = $1', [
      ids.other,
    ]);
    expect(still.rows[0]).toEqual({ status: 'new' });
  });

  it('accepts once, keeps the decision, and lists decided suggestions after open ones', async () => {
    const res = await call(A, 'POST', `/v1/insights/${ids.shown}/accept`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ id: ids.shown, status: 'applied' });
    const audit = await tdb.pool.query(
      'SELECT action, target_type, target_id FROM audit_events WHERE user_id = $1',
      [A],
    );
    expect(audit.rows).toEqual([
      { action: 'insights.accept', target_type: 'recommendation', target_id: ids.shown },
    ]);
    const again = await call(A, 'POST', `/v1/insights/${ids.shown}/dismiss`);
    expect(again.statusCode).toBe(404);
    const after = await tdb.pool.query('SELECT 1 FROM audit_events WHERE user_id = $1', [A]);
    expect(after.rows).toHaveLength(1);
    const list = await call(A, 'GET', '/v1/insights');
    expect(list.json<{ items: { status: string }[] }>().items.map((i) => i.status)).toEqual([
      'applied',
    ]);
  });

  it('rejects a malformed id and needs a signed-in user', async () => {
    expect((await call(A, 'POST', '/v1/insights/not-an-id/dismiss')).statusCode).toBe(400);
    const anon = await app.inject({ method: 'GET', url: '/v1/insights' });
    expect(anon.statusCode).toBe(401);
  });
});
