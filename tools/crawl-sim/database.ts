/**
 * T-832: the rehearsal's own SQL, all of it. The rehearsal builds a throwaway database the way an
 * integration test does, puts it on the simulated clock, seeds it with the world's boards, and
 * reads the measures from it. Truth about what the sites list comes from the world and is loaded
 * into a schema of its own (`sim`), so a measure joins what the crawler stored against what was
 * really there. Nothing here runs against a deployed database.
 */
import { readFileSync } from 'node:fs';
import pg from 'pg';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
} from '../../packages/db/src/__tests__/db.js';
import { installDatabaseClock } from '../../packages/db/src/__tests__/db.js';
import { parseGeoNames, seedGeoPlaces } from '../../packages/db/src/geo.js';
import { runMigrations } from '../../packages/db/src/migrate.js';
import { importTitleCatalog } from '../../packages/db/src/seed/titles/import.js';
import type { World } from './world.js';

const CHUNK = 20_000;
/** A job people can find: open, with its role and the fields the fixed rules read. */
const SEARCHABLE = `j.closed_at IS NULL AND j.role_id IS NOT NULL AND j.enrich_level <> 'none'`;
/** Jobs with the hiring system of their board. */
const JOBS = `(SELECT j.*, b.ats FROM jobs j JOIN company_boards b ON b.id = j.board_id)`;

export async function createRehearsalDatabase(): Promise<TestDatabase> {
  const tdb = await createTestDatabase({ migrate: false });
  const url = new URL(DATABASE_URL ?? '');
  url.pathname = `/${tdb.name}`;
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  try {
    await installDatabaseClock(admin, tdb.name);
  } finally {
    await admin.end();
  }
  // The pool's first connection is opened here, after the clock is on the search path.
  await runMigrations(tdb.pool);
  await tdb.pool.query(`
    CREATE SCHEMA sim;
    CREATE TABLE sim.searchable (job_id uuid PRIMARY KEY, at_ms bigint NOT NULL);
    CREATE TABLE sim.listed (ats text, external_id text, born_ms bigint, served_ms bigint,
                             PRIMARY KEY (ats, external_id));
    CREATE TABLE sim.removed (ats text, external_id text, removed_ms bigint, barred boolean,
                              PRIMARY KEY (ats, external_id));`);
  return tdb;
}

/** The job title list and the places the fixed rules look titles and locations up in. */
export async function seedCatalogs(pool: pg.Pool): Promise<void> {
  await importTitleCatalog(pool, []);
  const places = new URL('../../packages/db/src/seed/geo/fixture-places.tsv', import.meta.url);
  await seedGeoPlaces(pool, parseGeoNames(readFileSync(places, 'utf8')));
}

/** One company and one board per board of the world. */
export async function seedBoards(pool: pg.Pool, world: World): Promise<void> {
  for (let i = 0; i < world.boards.length; i += CHUNK) {
    const part = world.boards.slice(i, i + CHUNK);
    await pool.query(
      `WITH c AS (INSERT INTO companies (name) SELECT unnest($1::text[]) RETURNING id, name)
       INSERT INTO company_boards (company_id, ats, slug)
       SELECT c.id, b.ats, b.slug FROM unnest($2::text[], $1::text[]) AS b(ats, slug)
         JOIN c ON c.name = b.slug`,
      [part.map((b) => b.slug), part.map((b) => b.ats)],
    );
  }
}

/** Notes the simulated time at which each job first became searchable. Returns how many did. */
export async function markSearchable(pool: pg.Pool, atMs: number): Promise<number> {
  const res = await pool.query(
    `INSERT INTO sim.searchable (job_id, at_ms)
     SELECT j.id, $1 FROM jobs j
      WHERE ${SEARCHABLE} AND NOT EXISTS (SELECT 1 FROM sim.searchable s WHERE s.job_id = j.id)`,
    [atMs],
  );
  return res.rowCount ?? 0;
}

/** Replaces the truth tables with what the world lists, and has taken down, at `nowMs`. */
export async function loadTruth(
  pool: pg.Pool,
  world: World,
  nowMs: number,
  barred: (board: number) => boolean,
): Promise<void> {
  world.advanceAll(nowMs);
  await pool.query('TRUNCATE sim.listed, sim.removed');
  const rows: [string[], string[], number[], (number | null)[]] = [[], [], [], []];
  const flush = async (): Promise<void> => {
    if (rows[0].length === 0) return;
    await pool.query(
      `INSERT INTO sim.listed
       SELECT * FROM unnest($1::text[], $2::text[], $3::bigint[], $4::bigint[])`,
      rows,
    );
    for (const r of rows) r.length = 0;
  };
  for (const board of world.boards) {
    if (board.dead) continue;
    for (const p of board.postings) {
      rows[0].push(board.ats);
      rows[1].push(world.externalId(board, p.n));
      rows[2].push(p.bornMs);
      rows[3].push(p.servedMs);
    }
    if (rows[0].length >= CHUNK) await flush();
  }
  await flush();
  const seen = world.removals.filter((r) => r.wasServed);
  for (let i = 0; i < seen.length; i += CHUNK) {
    const part = seen.slice(i, i + CHUNK);
    await pool.query(
      `INSERT INTO sim.removed SELECT * FROM unnest($1::text[], $2::text[], $3::bigint[], $4::boolean[])
       ON CONFLICT DO NOTHING`,
      [
        part.map((r) => world.boards[r.board]?.ats ?? ''),
        part.map((r) => r.externalId),
        part.map((r) => r.removedMs),
        part.map((r) => barred(r.board)),
      ],
    );
  }
  await pool.query('ANALYZE sim.listed, sim.removed');
}

export interface CoverageRow {
  readonly ats: string;
  readonly listed: number;
  readonly stored: number;
  readonly searchable: number;
}

/** Per hiring system: what the sites list now, and how much of it is stored and searchable. */
export async function readCoverage(pool: pg.Pool): Promise<CoverageRow[]> {
  const res = await pool.query<CoverageRow>(
    `SELECT l.ats, count(*)::int AS listed,
            count(j.id) FILTER (WHERE j.closed_at IS NULL)::int AS stored,
            count(j.id) FILTER (WHERE ${SEARCHABLE})::int AS searchable
       FROM sim.listed l
       LEFT JOIN ${JOBS} j ON j.ats = l.ats AND j.external_id = l.external_id
      GROUP BY l.ats ORDER BY l.ats`,
  );
  return res.rows;
}

export interface BoardRow {
  readonly ats: string;
  readonly slug: string;
  readonly intervalS: number;
  readonly health: string;
  readonly paused: boolean;
  readonly retired: boolean;
}

export async function readBoards(pool: pg.Pool, nowMs: number): Promise<BoardRow[]> {
  const res = await pool.query<BoardRow>(
    `SELECT ats, slug, refresh_interval_s AS "intervalS", health,
            coalesce(paused_until > to_timestamp($1::float8 / 1000), false) AS paused,
            retired_at IS NOT NULL AS retired
       FROM company_boards`,
    [nowMs],
  );
  return res.rows;
}

export interface Duration {
  readonly count: number;
  readonly medianMinutes: number | null;
  readonly p95Minutes: number | null;
  /** Still waiting after the target time. */
  readonly late: number;
}

const minutes = (v: unknown): number | null =>
  v === null || v === undefined ? null : Math.round(Number(v) / 6_000) / 10;

/**
 * From the answer that first named a posting to the moment it was searchable. `fresh` are the
 * postings that appeared after the start; the rest are the first load.
 */
export async function readSearchableDelay(
  pool: pg.Pool,
  o: { readonly startMs: number; readonly nowMs: number; readonly targetMs: number },
): Promise<{ readonly fresh: Duration; readonly firstLoad: Duration }> {
  const res = await pool.query<Record<string, unknown>>(
    `SELECT (l.born_ms > $1) AS fresh, count(s.job_id)::int AS count,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY s.at_ms - l.served_ms) AS median,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY s.at_ms - l.served_ms) AS p95,
            count(*) FILTER (WHERE s.job_id IS NULL AND l.served_ms < $2::bigint - $3::bigint)::int
              AS late
       FROM sim.listed l
       LEFT JOIN ${JOBS} j ON j.ats = l.ats AND j.external_id = l.external_id
       LEFT JOIN sim.searchable s ON s.job_id = j.id
      WHERE l.served_ms IS NOT NULL
      GROUP BY 1`,
    [o.startMs, o.nowMs, o.targetMs],
  );
  const of = (fresh: boolean): Duration => {
    const r = res.rows.find((x) => x['fresh'] === fresh);
    return {
      count: Number(r?.['count'] ?? 0),
      medianMinutes: minutes(r?.['median']),
      p95Minutes: minutes(r?.['p95']),
      late: Number(r?.['late'] ?? 0),
    };
  };
  return { fresh: of(true), firstLoad: of(false) };
}

export interface Closing {
  /** Removals old enough to judge: taken down at least `judgeAfterMs` before the end. */
  readonly removed: number;
  readonly closed: number;
  readonly within24h: number;
  readonly within36h: number;
  /** Removals at least 60 hours old on boards no bot check stood in front of, and those closed in 60. */
  readonly judged60h: number;
  readonly within60h: number;
  readonly medianHours: number | null;
}

/** From the moment a site took a posting down to the moment its job was closed. */
export async function readClosing(pool: pg.Pool, nowMs: number): Promise<Closing> {
  const took = `(extract(epoch FROM j.closed_at) * 1000 - r.removed_ms)`;
  const old60 = `(NOT r.barred AND r.removed_ms <= $1::bigint - 60 * 3600000)`;
  const res = await pool.query<Record<string, unknown>>(
    `SELECT count(*)::int AS removed, count(j.closed_at)::int AS closed,
            count(*) FILTER (WHERE ${took} <= 24 * 3600000)::int AS within24h,
            count(*) FILTER (WHERE ${took} <= 36 * 3600000)::int AS within36h,
            count(*) FILTER (WHERE ${old60})::int AS judged60h,
            count(*) FILTER (WHERE ${old60} AND ${took} <= 60 * 3600000)::int AS within60h,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY ${took}) AS median
       FROM sim.removed r
       JOIN ${JOBS} j ON j.ats = r.ats AND j.external_id = r.external_id
      WHERE r.removed_ms <= $1::bigint - 36 * 3600000`,
    [nowMs],
  );
  const r = res.rows[0] ?? {};
  const median = r['median'];
  return {
    removed: Number(r['removed'] ?? 0),
    closed: Number(r['closed'] ?? 0),
    within24h: Number(r['within24h'] ?? 0),
    within36h: Number(r['within36h'] ?? 0),
    judged60h: Number(r['judged60h'] ?? 0),
    within60h: Number(r['within60h'] ?? 0),
    medianHours:
      median === null || median === undefined ? null : Math.round(Number(median) / 360_000) / 10,
  };
}

export interface Totals {
  readonly openJobs: number;
  readonly closedJobs: number;
  readonly searchable: number;
  readonly roles: number;
  readonly detailsWaiting: number;
  readonly quarantined: number;
  readonly databaseBytes: number;
}

export async function readTotals(pool: pg.Pool): Promise<Totals> {
  const res = await pool.query<Totals>(
    `SELECT (SELECT count(*) FROM jobs WHERE closed_at IS NULL)::int AS "openJobs",
            (SELECT count(*) FROM jobs WHERE closed_at IS NOT NULL)::int AS "closedJobs",
            (SELECT count(*) FROM jobs j WHERE ${SEARCHABLE})::int AS searchable,
            (SELECT count(*) FROM job_roles)::int AS roles,
            (SELECT count(*) FROM posting_detail_queue WHERE state = 'waiting')::int
              AS "detailsWaiting",
            (SELECT count(*) FROM posting_quarantine)::int AS quarantined,
            pg_database_size(current_database())::float8 AS "databaseBytes"`,
  );
  return res.rows[0] as Totals;
}

export interface TableRow {
  readonly table: string;
  readonly rows: number;
  readonly inserted: number;
  readonly updated: number;
  readonly deleted: number;
  readonly bytes: number;
}

/** Rows written per table since the database was made, and its size on disk, largest first. */
export async function readTables(pool: pg.Pool, limit = 12): Promise<TableRow[]> {
  await pool.query('SELECT pg_stat_force_next_flush()');
  const res = await pool.query<TableRow>(
    `SELECT relname AS "table", n_live_tup::float8 AS rows, n_tup_ins::float8 AS inserted,
            n_tup_upd::float8 AS updated, n_tup_del::float8 AS deleted,
            pg_total_relation_size(relid)::float8 AS bytes
       FROM pg_stat_user_tables WHERE schemaname = 'public'
      ORDER BY pg_total_relation_size(relid) DESC LIMIT $1`,
    [limit],
  );
  return res.rows;
}
