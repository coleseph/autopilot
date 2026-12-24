/**
 * CO-16 part 2 on real Postgres: the scam pass flags a scam posting and leaves a legitimate one,
 * scores each content once, scores an edited posting again, never flags again content a reviewer
 * cleared, and takes a flag back when an edit scores clean.
 */
import type { DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runScamPass } from './scam-pass.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const SCAM = 'Work from home. Pay a small fee to secure your spot, then start Monday.';
const LEGIT = 'We build payment tools. You will work on our API and own its reliability.';

describe.skipIf(DATABASE_URL === undefined)('scam pass (CO-16 part 2)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let company = '';
  let board = '';
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);

  const job = async (description: string, hash: string, url = 'https://boards.greenhouse.io/a/1') =>
    (
      (
        await q(
          `INSERT INTO jobs (company_id, board_id, external_id, canonical_url, title, description_text,
                             content_hash, first_seen_at, terms_flags)
           VALUES ($1, $2, $3, $4, 'Remote Assistant', $5, $6, now(), $7::jsonb) RETURNING id`,
          [company, board, randomUUID(), url, description, hash, JSON.stringify(TEST_TERMS_FLAGS)],
        )
      ).rows[0] as { id: string }
    ).id;
  const edit = (id: string, description: string, hash: string) =>
    q('UPDATE jobs SET description_text = $2, content_hash = $3 WHERE id = $1', [
      id,
      description,
      hash,
    ]);
  const flag = async (id: string) =>
    (
      await q(
        'SELECT auto_signals, auto_cleared_at, auto_content_hash, report_count FROM posting_report_flags WHERE job_id = $1',
        [id],
      )
    ).rows[0] as
      | {
          auto_signals: string[];
          auto_cleared_at: Date | null;
          auto_content_hash: string;
          report_count: number;
        }
      | undefined;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    company = (
      (await q(`INSERT INTO companies (name, domain) VALUES ('Acme','acme.com') RETURNING id`))
        .rows[0] as { id: string }
    ).id;
    board = (
      (
        await q(
          `INSERT INTO company_boards (ats, slug, company_id) VALUES ('greenhouse','acme',$1) RETURNING id`,
          [company],
        )
      ).rows[0] as { id: string }
    ).id;
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('flags the scam posting, leaves the legitimate one, and scores each content once', async () => {
    const bad = await job(SCAM, 'c1');
    const good = await job(LEGIT, 'c2');
    const first = await runScamPass(data);
    expect(first).toMatchObject({ scored: 2, flagged: 1, retracted: 0 });
    expect(await flag(bad)).toMatchObject({
      auto_signals: ['payment_request'],
      auto_content_hash: 'c1',
      report_count: 0,
    });
    expect(await flag(good)).toBeUndefined();
    expect((await runScamPass(data)).scored).toBe(0);
  });

  it('scores an edited posting again and takes the flag back when the edit is clean', async () => {
    const id = await job(SCAM, 'e1');
    await runScamPass(data);
    expect(await flag(id)).toBeDefined();
    await edit(id, LEGIT, 'e2');
    expect(await runScamPass(data)).toMatchObject({ scored: 1, retracted: 1 });
    expect(await flag(id)).toBeUndefined();
  });

  it('does not flag again content a reviewer cleared, but does flag an edit', async () => {
    const id = await job(SCAM, 'r1');
    await runScamPass(data);
    // No role may run the clear function yet (see posting-auto-flag.int.test.ts); the table owner
    // stands in for the future support action.
    await q('UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1', [id]);
    // Force a rescore of the same content (as a scorer change would).
    await q('UPDATE jobs SET scam_scored_hash = NULL WHERE id = $1', [id]);
    await runScamPass(data);
    expect((await flag(id))?.auto_cleared_at).not.toBeNull();
    await edit(id, `${SCAM} Limited spots.`, 'r2');
    await runScamPass(data);
    expect(await flag(id)).toMatchObject({ auto_content_hash: 'r2', auto_cleared_at: null });
  });

  it('skips closed postings and postings with no content hash', async () => {
    const closed = await job(SCAM, 'x1');
    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [closed]);
    const unhashed = await job(SCAM, 'x2');
    await q('UPDATE jobs SET content_hash = NULL WHERE id = $1', [unhashed]);
    await runScamPass(data);
    expect(await flag(closed)).toBeUndefined();
    expect(await flag(unhashed)).toBeUndefined();
  });

  it('works through a backlog in batches', async () => {
    for (let i = 0; i < 5; i += 1) await job(LEGIT, `b${String(i)}`);
    const s = await runScamPass(data, { batch: 2, maxBatches: 10 });
    expect(s.scored).toBeGreaterThanOrEqual(5);
  });
});
