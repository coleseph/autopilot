/**
 * T-831 benchmark (closes F-58 and the run T-308 AC 1 left open): the vector search with its
 * filters inside, against an exact search with the same filters, for 20 seeded profiles.
 *
 * It builds BENCH_MATCH_JOBS open jobs with clustered 1024-d vectors: 15% fully enriched and the
 * rest with rule-based fields only, 8% second postings of another job's role, a level and a work
 * mode each, places in five countries, and one small town. Skipped unless BENCH_MATCH_JOBS is set.
 * The nightly run uses 50,000; the recorded run at 500,000 is in docs/runbooks/match-recall.md:
 *
 *   BENCH_MATCH_JOBS=500000 BENCH_MATCH_OUT=/tmp/match-recall.json DATABASE_URL=... \
 *     pnpm exec vitest run --project integration match-recall.bench
 *
 * At 500,000 it needs about 8 GB of disk, shared_buffers of 4 GB or more for the timings to mean
 * anything, and about ten minutes on four cores.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import type { RecallFilterSpec } from '@autopilot/core';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type DataAccess } from './index.js';
import { eligible, recallJobs } from './match-recall.js';
import { toVectorLiteral } from './vector.js';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

const N = Number(process.env['BENCH_MATCH_JOBS'] ?? 0);
const OUT = process.env['BENCH_MATCH_OUT'];
const DIMS = 1024;
/** Nobody's own boards matter here: every job is on a confirmed board or on none. */
const USER = '00000000-0000-7000-8000-000000000831';
/** 2,500 jobs a cluster at every size, so a smaller run is as dense around a profile as the full one. */
const CLUSTERS = Math.max(8, Math.round(N / 2_500));
const BATCH = 500;
const LIMIT = 200;
/** T-308 AC 1: the time one vector recall may take, 95th percentile. The nightly runner gets more. */
const BUDGET_MS = Number(process.env['BENCH_MATCH_BUDGET_MS'] ?? 50);
const SYSTEM = { scope: 'discovery', reason: 'benchmark' } as const;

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

/** What each job is, from its position `n`. One statement a line, in order. */
const ATTRIBUTES = [
  `CREATE TEMP TABLE b AS SELECT id, row_number() OVER (ORDER BY external_id) AS n FROM jobs`,
  `CREATE INDEX ON b (n)`,
  `ANALYZE b`,
  `UPDATE jobs j SET
     enrich_level = CASE WHEN (b.n * 7919) % 100 < 15 THEN 'full' ELSE 'basic' END,
     enrich_status = 'done', enriched_hash = j.content_hash,
     seniority = (ARRAY['junior','mid','mid','senior','senior','senior','staff',NULL])[1 + (b.n * 31) % 8],
     remote_type = CASE WHEN b.n % 12500 = 1 THEN 'onsite' ELSE
       (ARRAY['onsite','onsite','onsite','onsite','onsite','hybrid','hybrid','remote','remote',NULL])[1 + (b.n * 17) % 10] END
   FROM b WHERE b.id = j.id`,
  // One role a job; every twelfth job is a second posting of the job before it.
  `INSERT INTO job_roles (primary_job_id) SELECT b.id FROM b WHERE b.n % 12 <> 0`,
  `UPDATE jobs j SET role_id = r.id FROM job_roles r WHERE r.primary_job_id = j.id`,
  `UPDATE jobs c SET role_id = p.role_id, duplicate_of = CASE WHEN bc.n % 24 = 0 THEN p.id END
     FROM b bc JOIN b bp ON bp.n = bc.n - 1 JOIN jobs p ON p.id = bp.id
    WHERE bc.n % 12 = 0 AND c.id = bc.id`,
  // 70% in the US, then Canada, Britain, Germany, India; 50 states; a town with one job in 12,500.
  // One large city holds a job in forty (T-886), spread over about ten miles around its centre.
  `INSERT INTO job_locations (job_id, raw, city, region, country, kind, lat, lon)
   SELECT b.id, 'bench',
     CASE WHEN b.n % 12500 = 1 THEN 'Bozeman' WHEN b.n % 40 = 3 THEN 'Gotham'
          ELSE 'City' || ((b.n * 13) % 20 * ((b.n * 7) % 20)) END,
     CASE WHEN b.n % 12500 = 1 THEN 'US-MT' WHEN b.n % 40 = 3 THEN 'US-NY'
          ELSE 'R' || (b.n * 13) % 50 END,
     CASE WHEN b.n % 12500 = 1 OR b.n % 40 = 3 THEN 'US' ELSE
       (ARRAY['US','US','US','US','US','US','US','US','US','US','US','US','US','US','CA','CA','GB','GB','DE','IN'])[1 + (b.n * 3) % 20] END,
     COALESCE(j.remote_type, 'onsite'),
     CASE WHEN b.n % 40 = 3 THEN 40.71 + ((b.n * 37) % 100 - 50) / 350.0 END,
     CASE WHEN b.n % 40 = 3 THEN -74.0 + ((b.n * 53) % 100 - 50) / 350.0 END
   FROM b JOIN jobs j ON j.id = b.id`,
  `ANALYZE jobs`,
  `ANALYZE job_locations`,
  `ANALYZE job_roles`,
];

/** The filters of five kinds of people; each is used by four of the 20 profiles. */
const FILTERS: readonly { readonly name: string; readonly filter: RecallFilterSpec }[] = [
  { name: 'no limits', filter: {} },
  { name: 'mid to senior', filter: { levels: ['junior', 'mid', 'senior', 'staff'] } },
  {
    name: 'remote or hybrid, senior, in the US',
    filter: {
      levels: ['mid', 'senior', 'staff'],
      workModes: ['remote', 'hybrid'],
      countries: ['US'],
    },
  },
  {
    name: 'on site, junior, in the US',
    filter: { levels: ['junior', 'mid'], workModes: ['onsite'], countries: ['US'] },
  },
  {
    name: 'on site or hybrid, in the US or Canada',
    filter: { workModes: ['onsite', 'hybrid'], countries: ['US', 'CA'] },
  },
];
/** Under 2% of the jobs: three of fifty states, for a person who will not move or work remotely. */
const NARROW: RecallFilterSpec = {
  workModes: ['onsite', 'hybrid'],
  countries: ['US'],
  areas: [{ region: 'R7' }, { region: 'R8' }, { region: 'R9' }],
};
/** What a search may take when its filter leaves too few jobs for the index to find 200. */
const NARROW_BUDGET_MS = 1_500;
const TOWN: RecallFilterSpec = {
  workModes: ['onsite'],
  countries: ['US'],
  areas: [{ region: 'MT', city: 'Bozeman' }],
};

describe.skipIf(DATABASE_URL === undefined || N === 0)(
  `T-831 vector recall benchmark (${String(N)} jobs)`,
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    const rand = rng(831);
    const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());
    const centers = Array.from({ length: CLUSTERS }, () =>
      unit(Array.from({ length: DIMS }, gauss)),
    );
    const point = (): number[] => {
      const c = centers[Math.floor(rand() * CLUSTERS)] as number[];
      return unit(c.map((x) => x + 0.35 * gauss() * Math.sqrt(1 / DIMS) * 3));
    };
    const sys = { ...SYSTEM, trace: testTraceOrigin() };

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'worker', { max: 2 });
      const db = await tdb.pool.connect();
      try {
        await db.query(
          `INSERT INTO jobs (title, terms_flags, external_id, content_hash)
           SELECT 'Job ' || g, $1::jsonb, 'bench' || lpad(g::text, 7, '0'), 'h' || g
           FROM generate_series(1, ${String(N)}) g`,
          [JSON.stringify(TEST_TERMS_FLAGS)],
        );
        const ids = (
          await db.query<{ id: string }>('SELECT id FROM jobs ORDER BY external_id')
        ).rows.map((r) => r.id);
        await db.query('DROP INDEX job_embeddings_vector_ef200_idx'); // built once, after the load
        for (let i = 0; i < ids.length; i += BATCH) {
          const slice = ids.slice(i, i + BATCH);
          await db.query(
            `INSERT INTO job_embeddings (job_id, model, vector, content_hash)
             SELECT j, 'bench', v::vector, 'h' FROM unnest($1::uuid[], $2::text[]) AS t(j, v)`,
            [slice, slice.map(() => toVectorLiteral(point()))],
          );
        }
        for (const statement of ATTRIBUTES) await db.query(statement);
        // The index as migration 0137 defines it. A build that fits in memory is many times faster.
        await db.query(`SET maintenance_work_mem = '2GB'`);
        await db.query('SET max_parallel_maintenance_workers = 3');
        await db.query(
          `CREATE INDEX job_embeddings_vector_ef200_idx ON job_embeddings
             USING hnsw (vector vector_cosine_ops) WITH (m = 16, ef_construction = 200)`,
        );
        await db.query('ANALYZE job_embeddings');
      } finally {
        db.release();
      }
    }, 7_200_000);
    afterAll(async () => {
      await data.close();
      // BENCH_MATCH_KEEP=1 leaves the database for measurements by hand; its name is written beside the results.
      if (process.env['BENCH_MATCH_KEEP'] === '1') {
        const kept = await tdb.pool.query<{ db: string }>('SELECT current_database() AS db');
        if (OUT !== undefined) writeFileSync(`${OUT}.db`, `${kept.rows[0]?.db ?? ''}\n`);
        await tdb.pool.end();
        return;
      }
      await tdb.drop();
    });

    const exact = (q: readonly number[], filter: RecallFilterSpec): Promise<string[]> =>
      data.withSystemTx(sys, async (tx) => {
        const v = sql`${toVectorLiteral(q)}::vector`;
        const res = await tx.execute<{ job_id: string }>(sql`
          SELECT e.job_id FROM job_embeddings e JOIN jobs j ON j.id = e.job_id
          WHERE e.model = 'bench' AND ${eligible(filter)}
          ORDER BY (e.vector <=> ${v}) + 0, e.job_id LIMIT ${LIMIT}`);
        return res.rows.map((r) => r.job_id);
      });
    const search = (q: readonly number[], filter: RecallFilterSpec): Promise<string[]> =>
      data.withSystemTx(sys, async (tx) =>
        (await recallJobs(tx, q, { model: 'bench', limit: LIMIT, filter, userId: USER })).map(
          (h) => h.jobId,
        ),
      );

    it(`T-831 AC 1: with 15% enriched, recall at 200 against the exact search with the same filters is 0.95 or more for 20 profiles, inside ${String(BUDGET_MS)} ms`, async () => {
      const profiles = Array.from({ length: 20 }, (_, i) => ({
        query: point(),
        ...(FILTERS[i % FILTERS.length] as (typeof FILTERS)[number]),
      }));
      const times: number[] = [];
      const rows: { name: string; recall: number; pool: number; p95: number }[] = [];
      const roles = new Set<string>();
      let enriched = 0;
      let total = 0;
      for (const kind of FILTERS) {
        const pool = await data.withSystemTx(sys, async (tx) => {
          const res = await tx.execute<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM jobs j WHERE ${eligible(kind.filter)}`,
          );
          return res.rows[0]?.n ?? 0;
        });
        let hit = 0;
        let want = 0;
        const own: number[] = [];
        for (const p of profiles.filter((x) => x.name === kind.name)) {
          const truth = new Set(await exact(p.query, p.filter));
          await search(p.query, p.filter); // the first call of a profile loads its part of the index
          let got: string[] = [];
          for (let run = 0; run < 5; run += 1) {
            const t0 = performance.now();
            got = await search(p.query, p.filter);
            own.push(performance.now() - t0);
          }
          hit += got.filter((id) => truth.has(id)).length;
          want += truth.size;
          // AC 2 at size: one posting a role, and jobs with rule-based fields only take part.
          const facts = await tdb.pool.query<{ role_id: string; enrich_level: string }>(
            'SELECT role_id, enrich_level FROM jobs WHERE id = ANY($1)',
            [got],
          );
          roles.clear();
          for (const f of facts.rows) roles.add(f.role_id);
          expect(roles.size).toBe(got.length);
          enriched += facts.rows.filter((f) => f.enrich_level === 'full').length;
          total += got.length;
        }
        own.sort((a, b) => a - b);
        times.push(...own);
        rows.push({
          name: kind.name,
          pool,
          recall: hit / Math.max(1, want),
          p95: own[Math.floor(0.95 * own.length)] ?? 0,
        });
      }
      times.sort((a, b) => a - b);
      const p = (f: number) => times[Math.min(times.length - 1, Math.floor(f * times.length))] ?? 0;
      const result = {
        jobs: N,
        profiles: profiles.length,
        p50Ms: Math.round(p(0.5) * 10) / 10,
        p95Ms: Math.round(p(0.95) * 10) / 10,
        enrichedShareOfResults: Math.round((enriched / Math.max(1, total)) * 1000) / 1000,
        kinds: rows.map((r) => ({
          ...r,
          recall: Math.round(r.recall * 1000) / 1000,
          p95: Math.round(r.p95 * 10) / 10,
        })),
      };
      console.log(`match recall bench: ${JSON.stringify(result)}`);
      if (OUT !== undefined) writeFileSync(OUT, `${JSON.stringify(result, null, 2)}\n`);
      for (const r of rows) expect(r.recall, r.name).toBeGreaterThanOrEqual(0.95);
      expect(p(0.95)).toBeLessThan(BUDGET_MS);
      // With 15% enriched, most of what a person gets has rule-based fields only.
      expect(result.enrichedShareOfResults).toBeLessThan(0.5);
    }, 3_600_000);

    it('T-831 AC 3: a profile limited to the one small town gets every matching job there', async () => {
      const there = await tdb.pool.query<{ id: string }>(
        `SELECT j.id FROM jobs j JOIN job_locations l ON l.job_id = j.id
          WHERE l.city = 'Bozeman' AND j.duplicate_of IS NULL
            AND EXISTS (SELECT 1 FROM job_roles r WHERE r.id = j.role_id AND r.primary_job_id = j.id)`,
      );
      expect(there.rows.length).toBeGreaterThan(0);
      expect(there.rows.length).toBeLessThanOrEqual(LIMIT);
      for (let i = 0; i < 3; i += 1) {
        const got = new Set(await search(point(), TOWN));
        expect(there.rows.filter((r) => !got.has(r.id))).toEqual([]);
      }
    }, 600_000);

    it(`a filter that leaves under 2% of the jobs returns what the index finds within its limit, in under ${String(NARROW_BUDGET_MS)} ms`, async () => {
      const times: number[] = [];
      let found = 0;
      for (let i = 0; i < 5; i += 1) {
        const q = point();
        await search(q, NARROW);
        const t0 = performance.now();
        const got = await search(q, NARROW);
        times.push(performance.now() - t0);
        const truth = new Set(await exact(q, NARROW));
        found += got.filter((id) => truth.has(id)).length / Math.max(1, truth.size);
      }
      times.sort((a, b) => a - b);
      const narrow = {
        worstMs: Math.round(times.at(-1) ?? 0),
        recall: Math.round((found / 5) * 1000) / 1000,
      };
      console.log(`match recall bench, narrow filter: ${JSON.stringify(narrow)}`);
      if (OUT !== undefined) {
        // Read without asking first whether the file is there: the first test may not have run.
        const recorded = ((): Record<string, unknown> => {
          try {
            return JSON.parse(readFileSync(OUT, 'utf8')) as Record<string, unknown>;
          } catch {
            return {};
          }
        })();
        writeFileSync(OUT, `${JSON.stringify({ ...recorded, narrow }, null, 2)}\n`);
      }
      expect(times.at(-1) ?? 0).toBeLessThan(NARROW_BUDGET_MS);
    }, 600_000);
  },
);
