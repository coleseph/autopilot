import { randomUUID } from 'node:crypto';
/**
 * T-308 benchmark: vector recall p95 under 50 ms (acceptance criterion 1) and recall quality
 * against an exact scan. It builds `BENCH_VECTOR_JOBS` clustered 1024-d vectors (default 20 000,
 * set 500000 for the release gate; that needs several GB of RAM and a long HNSW build) and is
 * skipped unless BENCH_VECTOR_JOBS is set, so the normal integration run stays fast.
 *
 *   BENCH_VECTOR_JOBS=500000 DATABASE_URL=... pnpm exec vitest run --project integration vector.bench
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DataAccess } from './index.js';
import { recallJobs, toVectorLiteral } from './vector.js';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
const N = Number(process.env['BENCH_VECTOR_JOBS'] ?? 0);
const DIMS = 1024;
const CLUSTERS = 200;
const BATCH = 500;

/** Small deterministic PRNG so runs are comparable. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const unit = (v: number[]): number[] => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => Math.round((x / n) * 1e5) / 1e5);
};

describe.skipIf(DATABASE_URL === undefined || N === 0)(
  `vector recall benchmark (${String(N)} jobs)`,
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    const rand = rng(308);
    const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
    const centers = Array.from({ length: CLUSTERS }, () =>
      unit(Array.from({ length: DIMS }, gauss)),
    );
    const point = (): number[] => {
      const c = centers[Math.floor(rand() * CLUSTERS)] as number[];
      return unit(c.map((x) => x + 0.35 * gauss() * Math.sqrt(1 / DIMS) * 3));
    };

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 2 });
      await tdb.pool.query(
        `INSERT INTO jobs (title, terms_flags, external_id, content_hash)
         SELECT 'Job ' || g, $1::jsonb, 'bench' || g, 'h' || g FROM generate_series(1, ${String(N)}) g`,
        [JSON.stringify(TEST_TERMS_FLAGS)],
      );
      const ids = (
        await tdb.pool.query<{ id: string }>('SELECT id FROM jobs ORDER BY external_id')
      ).rows.map((r) => r.id);
      await tdb.pool.query('DROP INDEX job_embeddings_vector_idx'); // build the index once, after the load
      for (let i = 0; i < ids.length; i += BATCH) {
        const slice = ids.slice(i, i + BATCH);
        await tdb.pool.query(
          `INSERT INTO job_embeddings (job_id, model, vector, content_hash)
         SELECT j, 'bench', v::vector, 'h' FROM unnest($1::uuid[], $2::text[]) AS t(j, v)`,
          [slice, slice.map(() => toVectorLiteral(point()))],
        );
      }
      await tdb.pool.query(
        'CREATE INDEX job_embeddings_vector_idx ON job_embeddings USING hnsw (vector vector_cosine_ops)',
      );
      await tdb.pool.query('ANALYZE job_embeddings');
    }, 3_600_000);
    afterAll(async () => {
      await data.close();
      await tdb.drop();
    });

    it('answers recall queries with p95 under 50 ms and recall@50 of at least 0.9', async () => {
      const queries = Array.from({ length: 100 }, point);
      const times: number[] = [];
      let hit = 0;
      let want = 0;
      for (const q of queries) {
        const t0 = performance.now();
        const got = await data.withSystemTx(
          { scope: 'discovery', reason: 'benchmark', trace: testTraceOrigin() },
          (tx) => recallJobs(tx, q, { model: 'bench', limit: 50, userId: randomUUID() }),
        );
        times.push(performance.now() - t0);
        const exact = await tdb.pool
          .query<{ job_id: string }>(
            `WITH x AS (SELECT job_id, vector <=> $1::vector AS d FROM job_embeddings
                    WHERE model = 'bench' ORDER BY d LIMIT 50) SELECT job_id FROM x`,
            [toVectorLiteral(q)],
          )
          .catch(() => ({ rows: [] as { job_id: string }[] }));
        const set = new Set(exact.rows.map((r) => r.job_id));
        hit += got.filter((g) => set.has(g.jobId)).length;
        want += set.size;
      }
      times.sort((a, b) => a - b);
      const p = (f: number) =>
        times[Math.min(times.length - 1, Math.floor(f * times.length))] as number;
      console.log(
        `recall bench: n=${String(N)} p50=${p(0.5).toFixed(1)}ms p95=${p(0.95).toFixed(1)}ms recall@50=${(hit / Math.max(1, want)).toFixed(3)}`,
      );
      expect(p(0.95)).toBeLessThan(50);
      expect(hit / Math.max(1, want)).toBeGreaterThanOrEqual(0.9);
    }, 600_000);
  },
);
