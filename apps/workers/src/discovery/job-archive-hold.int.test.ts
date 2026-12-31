/**
 * T-827 follow-up (W2 on #944): a use of a job that has not committed yet holds the job, so the
 * archive passes it by and its text stays. One case for each way app_jobs_in_use counts.
 */
import { type DataAccess } from '@autopilot/db';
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
const TERMS = {
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
} as const;

describe.skipIf(DATABASE_URL === undefined)('T-827 a use that is not committed yet', () => {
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
  const job = (name: string, days: number) =>
    one(
      `INSERT INTO jobs (source_id, board_id, external_id, title, normalized_title, terms_flags,
         description_text, description_hash, content_hash, listing_hash, enriched_hash,
         enrich_status, enrich_level, dedupe_fingerprint, version, first_seen_at, last_seen_at, closed_at)
       VALUES ($1, $2, $3::text, $3::text, $3::text, $4, 'The text', 'd', 'c-' || $3::text, 'l', 'c-' || $3::text, 'done', 'full',
         'f-' || $3::text, 1, now() - interval '90 days', now(), now() - make_interval(days => $5)) RETURNING id`,
      [source, board, name, JSON.stringify(TERMS), days],
    );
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
    for (const t of ['applications', 'contacts', 'saved_links', 'matches', 'posting_report_flags'])
      await q(`DELETE FROM ${t}`);
    await q('DELETE FROM jobs');
  });

  // Each way app_jobs_in_use counts: the write is open (uncommitted) while the archive runs.
  const ways: [string, (id: string, profile: string) => string[][] | Promise<string[][]>][] = [
    [
      'an application',
      (id) => [
        [
          "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, 'queued', 'manual', 'greenhouse')",
          user,
          id,
        ],
      ],
    ],
    [
      'a new saved match',
      (id, profile) => [
        [
          "INSERT INTO matches (user_id, profile_id, job_id, policy_version, status, saved_at) VALUES ($1, $2, $3, 'p1', 'scored', now())",
          user,
          profile,
          id,
        ],
      ],
    ],
    [
      'a save of an existing match',
      async (id, profile) => {
        await q(
          "INSERT INTO matches (user_id, profile_id, job_id, policy_version, status) VALUES ($1, $2, $3, 'p1', 'scored')",
          [user, profile, id],
        );
        return [['UPDATE matches SET saved_at = now() WHERE job_id = $1', id]];
      },
    ],
    [
      'an unskip of a saved match',
      async (id, profile) => {
        await q(
          "INSERT INTO matches (user_id, profile_id, job_id, policy_version, status, saved_at) VALUES ($1, $2, $3, 'p1', 'skipped', now())",
          [user, profile, id],
        );
        return [["UPDATE matches SET status = 'scored' WHERE job_id = $1", id]];
      },
    ],
    [
      'a contact',
      (id) => [["INSERT INTO contacts (user_id, job_id, name) VALUES ($1, $2, 'n')", user, id]],
    ],
    [
      'a saved link',
      (id) => [
        [
          "INSERT INTO saved_links (user_id, url, resolved_job_id, resolution_status) VALUES ($1, 'https://x.example/j', $2, 'resolved')",
          user,
          id,
        ],
      ],
    ],
    [
      'a new report flag',
      (id) => [
        [
          'INSERT INTO posting_report_flags (job_id, report_count, flagged_at) VALUES ($1, 3, now())',
          id,
        ],
      ],
    ],
    [
      'a flag set on an existing counter row',
      async (id) => {
        await q('INSERT INTO posting_report_flags (job_id, report_count) VALUES ($1, 1)', [id]);
        return [['UPDATE posting_report_flags SET flagged_at = now() WHERE job_id = $1', id]];
      },
    ],
    [
      'an automatic flag on an existing counter row',
      async (id) => {
        await q('INSERT INTO posting_report_flags (job_id, report_count) VALUES ($1, 1)', [id]);
        return [
          [
            "UPDATE posting_report_flags SET auto_flagged_at = now(), auto_content_hash = 'x', auto_signals = ARRAY['payment_request'] WHERE job_id = $1",
            id,
          ],
        ];
      },
    ],
  ];
  it.each(ways)('T-827: %s that is not committed yet keeps the text', async (name, write) => {
    const id = await job('held', 100);
    const profile = await one('INSERT INTO profiles (user_id, name) VALUES ($1, $2) RETURNING id', [
      user,
      randomUUID(),
    ]);
    const statements = await write(id, profile);
    const c = await tdb.pool.connect();
    try {
      await c.query('BEGIN');
      for (const [text, ...values] of statements) await c.query(text as string, values);
      // The write is open, so the archive passes the job by instead of reading a state that is
      // about to change.
      expect(await runJobArchive({ data })).toMatchObject({ archived: 0 });
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    expect(await runJobArchive({ data })).toMatchObject({ archived: 0 });
    expect(await withText(), name).toEqual(['held']);
  });
});
