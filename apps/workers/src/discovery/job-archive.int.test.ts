/**
 * T-827 on real Postgres: the text of a job closed for 30 days goes unless somebody uses the job, a
 * posting that comes back is stored and read again, and a year of turnover keeps the table small.
 *
 * T827_OPEN sets the number of open jobs in the simulated year; nightly runs it at 300,000.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  loadListingHashes,
  titleCandidates,
  upsertDiscoveredJobs,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runJobArchive } from './job-archive.js';

const it = originIt(vitestIt);
const OPEN = Number(process.env['T827_OPEN'] ?? 5_000);
const TERMS = {
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
} as const;

describe.skipIf(DATABASE_URL === undefined)('T-827 the archive of closed jobs', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let source = '';
  let board = '';
  const user = randomUUID();
  const q = async <T extends object>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query<T>(text, values)).rows;
  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const id = (await q<{ id: string }>(text, values))[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  /** A fully read job, closed `days` ago (null: open). */
  const job = async (name: string, days: number | null): Promise<string> => {
    const id = await one(
      `INSERT INTO jobs (source_id, board_id, external_id, title, normalized_title, terms_flags,
         description_text, description_hash, content_hash, listing_hash, enriched_hash,
         enrich_status, enrich_level, dedupe_fingerprint, version, first_seen_at, last_seen_at, closed_at)
       VALUES ($1, $2, $3::text, $3::text, $3::text, $4, 'The text', 'd', 'c-' || $3::text, 'l', 'c-' || $3::text, 'done', 'full',
         'f-' || $3::text, 1, now() - interval '90 days', now(), now() - make_interval(days => $5)) RETURNING id`,
      [source, board, name, JSON.stringify(TERMS), days],
    );
    await q(
      "INSERT INTO job_requirements (job_id, kind, text, route) VALUES ($1, 'skill', 'x', 'extractRequirements')",
      [id],
    );
    await q("INSERT INTO job_knockouts (job_id, kind, text) VALUES ($1, 'clearance', 'x')", [id]);
    return id;
  };
  const withText = async () =>
    (
      await q<{ id: string }>(
        'SELECT external_id AS id FROM jobs WHERE description_text IS NOT NULL ORDER BY 1',
      )
    ).map((r) => r.id);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await q("INSERT INTO users (id, workos_user_id, email) VALUES ($1, 'w', 'a@example.test')", [
      user,
    ]);
    source = await one(
      "INSERT INTO job_sources (key, name, terms_flags) VALUES ('fixture_ats', 'Fixture', $1) RETURNING id",
      [JSON.stringify(TERMS)],
    );
    board = await one(
      "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('fixture', 'acme', 'import') RETURNING id",
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    for (const t of ['applications', 'contacts', 'saved_links', 'matches', 'job_enrichments'])
      await q(`DELETE FROM ${t}`);
    await q('DELETE FROM job_requirements');
    await q('DELETE FROM job_knockouts');
    await q('DELETE FROM jobs');
  });

  it('T-827: a job closed for 30 days loses its text and readings, and keeps its slim row', async () => {
    await job('open', null);
    await job('young', 29);
    const old = await job('old', 31);
    // A batch of one: a run goes on until nothing is due.
    await job('older', 400);
    expect(await runJobArchive({ data, batch: 1 })).toEqual({
      looked: 2,
      archived: 2,
      enrichmentsDeleted: 0,
    });
    expect(await withText()).toEqual(['open', 'young']);
    expect(
      await q(
        `SELECT title, dedupe_fingerprint, closed_at IS NOT NULL AS closed, content_hash, listing_hash,
                (SELECT count(*)::int FROM job_requirements r WHERE r.job_id = jobs.id) AS reqs,
                (SELECT count(*)::int FROM job_knockouts k WHERE k.job_id = jobs.id) AS knocks
           FROM jobs WHERE id = $1`,
        [old],
      ),
    ).toEqual([
      {
        title: 'old',
        dedupe_fingerprint: 'f-old',
        closed: true,
        content_hash: null,
        listing_hash: null,
        reqs: 0,
        knocks: 0,
      },
    ]);
    expect(await q("SELECT id FROM audit_events WHERE actor = 'system:job_archive'")).toHaveLength(
      1,
    );
    expect(await runJobArchive({ data })).toMatchObject({ looked: 0, archived: 0 });
  });

  it('T-827 AC 3: a run that is cut off keeps what it did, and the next one goes on', async () => {
    for (const n of ['a', 'b', 'c']) await job(n, 100);
    let batches = 0;
    const cutOff: DataAccess = {
      ...data,
      withSystemTx: (request, fn) => {
        batches += 1;
        if (batches === 2) return Promise.reject(new Error('the worker stopped'));
        return data.withSystemTx(request, fn);
      },
    };
    await expect(runJobArchive({ data: cutOff, batch: 1 })).rejects.toThrow('the worker stopped');
    expect(await withText()).toHaveLength(2);
    expect(await runJobArchive({ data })).toMatchObject({ looked: 2, archived: 2 });
    expect(await withText()).toEqual([]);
  });

  it('T-827 AC 2: a job somebody uses keeps its text for as long as they do', async () => {
    const used = {
      applied: await job('applied', 100),
      saved: await job('saved', 100),
      skipped: await job('skipped', 100),
      linked: await job('linked', 100),
      contact: await job('contact', 100),
      flagged: await job('flagged', 100),
    };
    await job('unused', 100);
    const application = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'one_tap', 'greenhouse') RETURNING id",
      [user, used.applied],
    );
    const profile = await one('INSERT INTO profiles (user_id, name) VALUES ($1, $2) RETURNING id', [
      user,
      'p',
    ]);
    await q(
      `INSERT INTO matches (user_id, profile_id, job_id, policy_version, status, saved_at)
       VALUES ($1, $2, $3, 'p1', 'scored', now()), ($1, $2, $4, 'p1', 'skipped', now())`,
      [user, profile, used.saved, used.skipped],
    );
    await q(
      "INSERT INTO saved_links (user_id, url, resolved_job_id, resolution_status) VALUES ($1, 'https://x.example/j', $2, 'resolved')",
      [user, used.linked],
    );
    await q("INSERT INTO contacts (user_id, job_id, name) VALUES ($1, $2, 'n')", [
      user,
      used.contact,
    ]);
    await q(
      'INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 3, now())',
      [used.flagged],
    );
    expect(await runJobArchive({ data, batch: 2 })).toMatchObject({ looked: 7, archived: 2 });
    expect(await withText()).toEqual(['applied', 'contact', 'flagged', 'linked', 'saved']);

    await q('DELETE FROM applications WHERE id = $1', [application]);
    expect(await runJobArchive({ data })).toMatchObject({ looked: 5, archived: 1 });
    expect(await withText()).toEqual(['contact', 'flagged', 'linked', 'saved']);
  });

  it('T-827 AC 2: an application that arrives during a batch waits for it, and is not lost', async () => {
    const id = await job('busy', 100);
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query(
        "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'manual', 'greenhouse')",
        [user, id],
      );
      // The open transaction holds the job, so this run passes it by.
      expect(await runJobArchive({ data })).toMatchObject({ looked: 0, archived: 0 });
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    expect(await runJobArchive({ data })).toMatchObject({ looked: 1, archived: 0 });
    expect(await withText()).toEqual(['busy']);
  });

  it('T-827: a posting that comes back is stored in full and read again', async () => {
    await job('back', 60);
    await runJobArchive({ data });
    // Nothing tells the crawl that the posting is unchanged, so it asks for all of it.
    expect((await sys((tx) => loadListingHashes(tx, board))).size).toBe(0);
    await sys((tx) =>
      upsertDiscoveredJobs(tx, {
        sourceId: source,
        boardId: board,
        jobs: [
          {
            externalId: 'back',
            canonicalUrl: 'https://boards.example/back',
            title: 'back',
            descriptionText: 'The text',
            termsFlags: TERMS,
            listingHash: 'l',
          },
        ],
      }),
    );
    expect(
      await q(
        `SELECT description_text, closed_at, listing_hash, enrich_status, dedupe_fingerprint, version,
                content_hash IS NOT NULL AS hashed FROM jobs`,
      ),
    ).toEqual([
      {
        description_text: 'The text',
        closed_at: null,
        listing_hash: 'l',
        enrich_status: 'pending',
        dedupe_fingerprint: null,
        version: 2,
        hashed: true,
      },
    ]);
  });

  it('T-827: model readings no job refers to go after 90 days', async () => {
    await job('open', null);
    await job('closed', 5);
    const reading = (hash: string, days: number) =>
      q(
        `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, created_at, updated_at)
         VALUES ($1, 1, '[]', '[]', '{}', now() - make_interval(days => $2), now() - make_interval(days => $2))`,
        [hash, days],
      );
    await reading('c-open', 200);
    await reading('c-closed', 200);
    await reading('gone', 91);
    await reading('gone-young', 89);
    expect(await runJobArchive({ data })).toMatchObject({ enrichmentsDeleted: 1 });
    expect(await q('SELECT content_hash AS h FROM job_enrichments ORDER BY 1')).toEqual([
      { h: 'c-closed' },
      { h: 'c-open' },
      { h: 'gone-young' },
    ]);
  });

  it('T-827: users cannot call the function, and it answers only under its own scope', async () => {
    await expect(sys((tx) => tx.execute("SELECT app_jobs_in_use('{}'::uuid[])"))).rejects.toThrow();
    const [grant] = await q<{ ok: boolean }>(
      "SELECT has_function_privilege('autopilot_app', 'app_jobs_in_use(uuid[])', 'EXECUTE') AS ok",
    );
    expect(grant?.ok).toBe(false);
  });

  it('T-827 AC 1, T-827 AC 3: after a year of 8% weekly turnover the table holds under 1.5 times the open jobs with text', async () => {
    const family = await one("INSERT INTO title_families (name) VALUES ('F') RETURNING id");
    const title = await one(
      "INSERT INTO title_catalog (title, family_id) VALUES ('Engineer', $1) RETURNING id",
      [family],
    );
    const start = Date.now() - 52 * 7 * 86_400_000;
    const add = (n: number, at: Date) =>
      q(
        `INSERT INTO jobs (source_id, board_id, external_id, title, normalized_title, terms_flags,
           description_text, title_id, content_hash, enriched_hash, enrich_status, enrich_level,
           first_seen_at, last_seen_at)
         SELECT $1, $2, gen_random_uuid()::text, 'Engineer', 'engineer', $3,
                (SELECT string_agg(md5(random()::text || g || s), ' ') FROM generate_series(1, 90) s),
                $6, gen_random_uuid()::text, NULL, 'done', 'full', $5, $5
           FROM generate_series(1, $4) g`,
        [source, board, JSON.stringify(TERMS), n, at, title],
      );
    await add(OPEN, new Date(start));
    const turnover = Math.round(OPEN * 0.08);
    let slowest = 0;
    const timed: DataAccess = {
      ...data,
      withSystemTx: async (request, fn) => {
        const from = performance.now();
        const out = await data.withSystemTx(request, fn);
        slowest = Math.max(slowest, performance.now() - from);
        return out;
      },
    };
    for (let week = 1; week <= 52; week++) {
      const now = new Date(start + week * 7 * 86_400_000);
      await q(
        `UPDATE jobs SET closed_at = $1 WHERE id IN
           (SELECT id FROM jobs WHERE closed_at IS NULL ORDER BY random() LIMIT $2)`,
        [now, turnover],
      );
      await add(turnover, now);
      if (week % 13 === 0) await q('VACUUM ANALYZE jobs');
      await runJobArchive({ data: week === 52 ? timed : data, now });
    }
    await q('VACUUM ANALYZE jobs');
    const [n] = await q<{ all: number; open: number; text: number; mb: number }>(
      `SELECT count(*)::int AS all, count(*) FILTER (WHERE closed_at IS NULL)::int AS open,
              count(description_text)::int AS text,
              round(pg_table_size('jobs') / 1e6)::int AS mb FROM jobs`,
    );
    const from = performance.now();
    expect(await sys((tx) => titleCandidates(tx, [title], 300, user))).toHaveLength(300);
    const recall = performance.now() - from;
    console.log(
      `T-827: ${String(n?.all)} jobs, ${String(n?.open)} open, ${String(n?.text)} with text, ${String(n?.mb)} MB, slowest batch ${slowest.toFixed(0)} ms, recall ${recall.toFixed(0)} ms`,
    );
    expect(n?.all).toBe(OPEN + 52 * turnover);
    expect(n?.open).toBe(OPEN);
    expect(n?.text).toBeLessThan(1.5 * OPEN);
    // The rows of a batch are locked for its transaction, so that is the longest any lock is held.
    expect(slowest).toBeLessThan(1_000);
    expect(recall).toBeLessThan(500);
  }, 1_800_000);
});
