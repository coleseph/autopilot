/**
 * Seeds a hot-path dataset in bulk SQL (T-715): titles, enriched jobs spread over them, users with
 * one profile each, and scored matches of every profile against a slice of the jobs. Shared by the
 * EXPLAIN test (a few thousand rows) and the benchmark (`pnpm --filter @autopilot/db bench`).
 * Test and benchmark databases only.
 */
import type pg from 'pg';
import { TEST_TERMS_FLAGS } from './db.js';

export interface HotPathSeed {
  readonly jobs: number;
  readonly users: number;
  /** Scored matches per profile (spread over the jobs). */
  readonly matchesPerProfile: number;
  readonly titles: number;
}

export interface SeededIds {
  readonly titleIds: string[];
  readonly userIds: string[];
  readonly profileIds: string[];
  /** The identity-provider id of each user, in the same order as `userIds`. */
  readonly idpIds: string[];
}

export async function seedHotPaths(pool: pg.Pool, seed: HotPathSeed): Promise<SeededIds> {
  const q = async (text: string, values: unknown[] = []) => pool.query(text, values);
  await q("INSERT INTO title_families (name) VALUES ('bench') ON CONFLICT DO NOTHING");
  await q(
    `INSERT INTO title_catalog (title, normalized, onet_code, source, family_id)
     SELECT 'Title ' || g, 'title ' || g, 'bench-' || g, 'bench', (SELECT id FROM title_families LIMIT 1)
     FROM generate_series(1, $1) g`,
    [seed.titles],
  );
  await q(
    `INSERT INTO jobs (title, title_id, terms_flags, enrich_status, enrich_level, last_seen_at, first_seen_at, content_hash, closed_at)
     SELECT 'Job ' || g,
            (SELECT id FROM title_catalog WHERE source = 'bench' ORDER BY id OFFSET (g % $1) LIMIT 1),
            $2::jsonb, CASE WHEN g % 10 = 0 THEN 'pending' ELSE 'done' END,
            CASE WHEN g % 10 = 0 THEN 'none' ELSE 'full' END,
            now() - (g % 5000) * interval '1 minute', now() - interval '30 days', 'h' || g,
            CASE WHEN g % 20 = 0 THEN now() ELSE NULL END
     FROM generate_series(1, $3) g`,
    [seed.titles, JSON.stringify(TEST_TERMS_FLAGS), seed.jobs],
  );
  await q(
    `INSERT INTO users (workos_user_id, email)
     SELECT 'bench-' || g, 'bench' || g || '@example.test' FROM generate_series(1, $1) g`,
    [seed.users],
  );
  await q(
    `INSERT INTO profiles (user_id, name) SELECT id, 'Bench' FROM users WHERE workos_user_id LIKE 'bench-%'`,
  );
  // Each profile is matched against matchesPerProfile jobs, picked by row position from a scratch
  // numbering of the jobs (an offset-per-profile lateral would rescan the table per profile).
  await q('DROP TABLE IF EXISTS bench_job_n');
  await q(
    'CREATE UNLOGGED TABLE bench_job_n AS SELECT id, row_number() OVER (ORDER BY id) AS n FROM jobs',
  );
  await q('CREATE UNIQUE INDEX ON bench_job_n (n)');
  await q(
    `INSERT INTO matches (user_id, profile_id, job_id, score, policy_version, status)
     SELECT p.user_id, p.id, bj.id, (random() * 0.5 + 0.5), 'bench', 'scored'
     FROM (SELECT id, user_id, row_number() OVER (ORDER BY id) AS rn FROM profiles WHERE name = 'Bench') p
     CROSS JOIN generate_series(0, $2::int - 1) s
     JOIN bench_job_n bj ON bj.n = 1 + ((p.rn * 7919 + s) % $1::int)`,
    [seed.jobs, seed.matchesPerProfile],
  );
  await q('DROP TABLE bench_job_n');
  await q('ANALYZE jobs, matches, title_catalog, profiles');
  const titleIds = (
    await q("SELECT id FROM title_catalog WHERE source = 'bench' ORDER BY id")
  ).rows.map((r: { id: string }) => r.id);
  const profiles = (
    await q(
      `SELECT p.id, p.user_id, u.workos_user_id
       FROM profiles p JOIN users u ON u.id = p.user_id WHERE p.name = 'Bench' ORDER BY p.id`,
    )
  ).rows as { id: string; user_id: string; workos_user_id: string }[];
  return {
    titleIds,
    userIds: profiles.map((r) => r.user_id),
    profileIds: profiles.map((r) => r.id),
    idpIds: profiles.map((r) => r.workos_user_id),
  };
}

/**
 * Inserts `rows` pending `workflow.draft` outbox rows with valid payloads (two ids), due now. A row
 * the claim's payload check rejects would be marked dead and measure nothing.
 */
export async function seedOutbox(pool: pg.Pool, userId: string, rows: number): Promise<void> {
  await pool.query(
    `INSERT INTO outbox (user_id, topic, payload, idempotency_key, status, available_at)
     SELECT $1::uuid, 'workflow.draft',
            jsonb_build_object('applicationId', gen_random_uuid(), 'userId', $1::uuid::text),
            'load-' || g, 'pending', now() - interval '1 minute'
     FROM generate_series(1, $2::int) g`,
    [userId, rows],
  );
  await pool.query('ANALYZE outbox');
}
