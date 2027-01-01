/**
 * T-828 AC 3 on real Postgres 16: each planted fault goes through the real pass, and the published values are
 * given to the alarm thresholds in CRAWL_MEASURES (the same constants the deployed alarms use; an infra test
 * checks those). A healthy seed raises nothing.
 */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { CRAWL_MEASURES } from '@autopilot/observability/alert-rules';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runCrawlMeasures, type Published } from './measures.js';

const it = originIt(vitestIt);
const BOARDS = 20;
const PER_BOARD = 10;

/** Whether the alarm built from CRAWL_MEASURES would breach on this published value. */
function breached(p: Published): boolean {
  const m = CRAWL_MEASURES;
  switch (p.metric) {
    case 'crawl.coverage_ratio':
      return p.value < m.coverage.alarmBelow;
    case 'crawl.coverage_change':
      return p.value < -m.coverage.alarmDropPoints;
    case 'crawl.listed_change_ratio':
      return p.value < m.listedDrop.alarmBelow;
    case 'crawl.freshness_ratio':
      return (
        p.value < (p.vendor === 'jsonld' ? m.freshness.jsonldAlarmBelow : m.freshness.alarmBelow)
      );
    case 'crawl.searchable_ratio':
      return p.value < m.searchable.alarmBelow;
    case 'crawl.closed_ratio':
      return p.value < m.closed.alarmBelow;
    case 'crawl.stale_hosts':
      return p.value >= m.staleHost.alarmAt;
    default:
      throw new Error(`no alarm for ${p.metric}`);
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-828 planted faults raise their alarm', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let sourceId = '';
  const q = <T extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args).then((r) => r.rows);

  const TERMS =
    '{"v":1,"source":"fixture_ats","access":"public_api","automatedApply":"allowed","attributionRequired":false,"rawRetentionDays":90,"reviewedAt":"2026-12-19"}';

  /** A healthy system: 20 boards read now, each listing and storing 10 postings, all with a role. */
  async function seed(ats: string): Promise<void> {
    await q(
      `INSERT INTO company_boards (ats, slug, read_ok_at, listed_count, elsewhere_count, listing_complete,
                                   host_key, refresh_interval_s)
       SELECT $1, $1 || '-' || b, now(), $2, 0, true, $1 || '-host-' || b || '.example.com', 3600
         FROM generate_series(0, $3::int - 1) b`,
      [ats, PER_BOARD, BOARDS],
    );
    await q(
      `INSERT INTO jobs (source_id, board_id, external_id, canonical_url, title, terms_flags, first_seen_at, last_seen_at)
       SELECT $1, b.id, b.slug || '-' || g, 'https://x.example/' || b.slug || '/' || g, 'Engineer', $2::jsonb,
              now() - interval '2 hours', now()
         FROM company_boards b, generate_series(0, $4::int - 1) g WHERE b.ats = $3`,
      [sourceId, TERMS, ats, PER_BOARD],
    );
    await q(
      `WITH r AS (INSERT INTO job_roles (primary_job_id)
                  SELECT j.id FROM jobs j JOIN company_boards b ON b.id = j.board_id WHERE b.ats = $1
                  RETURNING id, primary_job_id)
       UPDATE jobs SET role_id = r.id FROM r WHERE jobs.id = r.primary_job_id`,
      [ats],
    );
    // The jobs were found on time: the hour's counts as the role and closing steps write them.
    await q(
      `INSERT INTO crawl_latency_hourly (hour, ats, kind, within_n, over_n)
       VALUES (date_trunc('hour', now()), $1, 'searchable', 200, 0), (date_trunc('hour', now()), $1, 'closed', 50, 0)`,
      [ats],
    );
  }

  const pass = async (): Promise<Published[]> => {
    await q('DELETE FROM crawl_measures');
    return runCrawlMeasures({ data });
  };
  const alarms = (published: Published[], vendor: string): string[] =>
    published.filter((p) => (p.vendor ?? vendor) === vendor && breached(p)).map((p) => p.metric);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    sourceId = (
      await q<{ id: string }>(
        `INSERT INTO job_sources (key, name, terms_flags, licence_note)
         VALUES ('fixture_ats', 'Fixture', '{"v":1,"source":"fixture_ats","access":"public_api","automatedApply":"allowed","attributionRequired":false,"rawRetentionDays":90,"reviewedAt":"2026-12-19"}'::jsonb, 'test')
         RETURNING id`,
      )
    )[0]?.id as string;
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await q('DELETE FROM crawl_latency_hourly');
    await q('DELETE FROM jobs');
    await q('DELETE FROM job_roles');
    await q('DELETE FROM company_boards');
  });

  it('T-828 AC 3: a healthy seed raises no alarm', async () => {
    await seed('greenhouse');
    const out = await pass();
    expect(out.filter((p) => p.vendor === 'greenhouse').length).toBeGreaterThanOrEqual(4);
    expect(out.filter(breached)).toEqual([]);
  });

  it('T-828 AC 3: 10% of one system’s stored jobs deleted behind the crawler’s back raises crawl-coverage', async () => {
    await seed('greenhouse');
    await seed('lever');
    await q(
      `DELETE FROM jobs WHERE id IN (
         SELECT j.id FROM jobs j JOIN company_boards b ON b.id = j.board_id
          WHERE b.ats = 'greenhouse' AND j.external_id LIKE '%-0' )`,
    );
    const out = await pass();
    expect(alarms(out, 'greenhouse')).toContain('crawl.coverage_ratio');
    expect(alarms(out, 'lever')).toEqual([]);
  });

  it('T-828 AC 3: one system’s answers shrink by 30%, still valid, raises crawl-listed-drop and not coverage', async () => {
    await seed('ashby');
    // A day ago every board listed 10; now 7 and the 10 we stored are still open (coverage looks fine).
    await q(
      `INSERT INTO crawl_board_runs (board_id, lease_seq, ats, ended_at, outcome, listed, complete)
       SELECT id, 1, ats, now() - interval '25 hours', 'ok', 10, true FROM company_boards`,
    );
    await q('UPDATE company_boards SET listed_count = 7');
    const out = await pass();
    expect(alarms(out, 'ashby')).toContain('crawl.listed_change_ratio');
    expect(alarms(out, 'ashby')).not.toContain('crawl.coverage_ratio');
  });

  it('T-828 AC 3: the role step stopped for two hours raises crawl-searchable', async () => {
    await seed('recruitee');
    await q(`UPDATE jobs SET role_id = NULL WHERE first_seen_at IS NOT NULL`);
    await q('DELETE FROM crawl_latency_hourly');
    const out = await pass();
    expect(alarms(out, 'recruitee')).toContain('crawl.searchable_ratio');
  });

  it('T-828 AC 3: one host of ten boards timing out for three cadences raises crawl-stale-host', async () => {
    await seed('workable');
    await q(
      `UPDATE company_boards SET host_key = 'jobs.stuck.example.com',
              read_ok_at = now() - interval '3 hours', fail_reason = 'timeout'
        WHERE id IN (SELECT id FROM company_boards ORDER BY slug LIMIT 10)`,
    );
    const out = await pass();
    expect(out.find((p) => p.metric === 'crawl.stale_hosts')?.value).toBe(1);
    expect(out.filter((p) => p.metric === 'crawl.stale_hosts').some(breached)).toBe(true);
  });

  it('T-828 AC 3: second listings that never come after a removal raise crawl-closed', async () => {
    await seed('smartrecruiters');
    await q('DELETE FROM crawl_latency_hourly');
    await q(
      `UPDATE jobs SET missing_count = 1, first_missing_at = now() - interval '40 hours',
              last_seen_at = now() - interval '41 hours' WHERE external_id LIKE '%-1'`,
    );
    const out = await pass();
    expect(alarms(out, 'smartrecruiters')).toContain('crawl.closed_ratio');
  });

  it('T-828: a system with fewer than 20 active boards publishes no ratio, and its row is still written', async () => {
    for (let b = 0; b < 3; b++)
      await q(
        `INSERT INTO company_boards (ats, slug, read_ok_at, listed_count, listing_complete)
         VALUES ('lever', $1, now(), 5, true)`,
        [`few-${String(b)}`],
      );
    const out = await pass();
    expect(out.filter((p) => p.vendor === 'lever')).toEqual([]);
    expect(await q("SELECT 1 FROM crawl_measures WHERE ats = 'lever'")).toHaveLength(1);
  });
});
