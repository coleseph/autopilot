/**
 * T-894 part 2 (D3), real Postgres: the jobs of a board nobody has confirmed reach only the person
 * who added it. The pre-match recall, the match write, the queue and the vector prune all use the
 * one rule in `board-visibility.ts`.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { saveMatches, titleCandidates, type ScoredResult } from './match-repo.js';
import { markBasicForUpgrade } from './enrichment.js';
import { loadQueueCandidates } from './queue.js';
import { withSystemTx, withUserTx } from './tx.js';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const TERMS = JSON.stringify({
  v: 1,
  source: 'fixture_ats',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});

describe.skipIf(DATABASE_URL === undefined)('T-894 board visibility', () => {
  let tdb: TestDatabase;
  let db: Database;
  let worker: Database;
  let title: string;
  let company: string;
  let n = 0;
  const q = async <T>(text: string, values: unknown[] = []) =>
    (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const id = (await q<{ id: string }>(text, values))[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  const board = (confirmed: boolean): Promise<string> => {
    n += 1;
    return one(
      `INSERT INTO company_boards (company_id, ats, slug, discovered_via, confirmed_via)
       VALUES ($1, 'greenhouse', $2, 'directory', $3) RETURNING id`,
      [company, `vis-${String(n)}`, confirmed ? 'import' : null],
    );
  };
  const job = (boardId: string | null): Promise<string> =>
    one(
      `INSERT INTO jobs (title, title_id, company_id, board_id, terms_flags, content_hash,
                         enrich_status, enrich_level, enriched_at, last_seen_at)
       VALUES ('Engineer', $1, $2, $3, $4::jsonb, $5, 'done', 'full', now(), now()) RETURNING id`,
      [title, company, boardId, TERMS, randomUUID()],
    );
  const user = async (): Promise<{ user: string; profile: string }> => {
    n += 1;
    const u = await one('INSERT INTO users (workos_user_id, email) VALUES ($1, $2) RETURNING id', [
      `w_vis_${String(n)}`,
      `vis${String(n)}@x.test`,
    ]);
    const profile = await one(
      "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
      [u],
    );
    return { user: u, profile };
  };
  const scored = (jobId: string) => ({
    jobId,
    result: {
      status: 'scored',
      score: 0.8,
      raw: 0.8,
      components: {},
      knockouts: [],
      unknowns: [],
      explanation: 'x',
      weightsVersion: 'fit-w1',
    } as unknown as ScoredResult,
    lane: { lane: 'one_tap' as const, reasons: [], policyVersion: 'lane-v1' },
  });
  const recall = (who: { user: string }) =>
    withUserTx(db, who.user, (tx) => titleCandidates(tx, [title], 500, who.user));
  const save = (who: { user: string; profile: string }, jobs: readonly string[]) =>
    withUserTx(db, who.user, (tx) => saveMatches(tx, who.user, who.profile, jobs.map(scored), []));
  const matched = async (profile: string) =>
    (
      await q<{ job_id: string }>('SELECT job_id FROM matches WHERE profile_id = $1', [profile])
    ).map((r) => r.job_id);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    worker = await loginDatabase(tdb, 'worker');
    const fam = await one(
      "INSERT INTO title_families (name, track) VALUES ('Vis', 'tech') RETURNING id",
    );
    title = await one(
      "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Vis Engineer', 'vis engineer', $1) RETURNING id",
      [fam],
    );
    company = await one("INSERT INTO companies (name) VALUES ('Vis Co') RETURNING id");
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-894 AC 3: the person who added a board sees its jobs, nobody else does', async () => {
    const owner = await user();
    const other = await user();
    const mine = await board(false);
    await q('INSERT INTO user_boards (user_id, board_id) VALUES ($1, $2)', [owner.user, mine]);
    const added = await job(mine);
    const confirmed = await job(await board(true));
    const loose = await job(null);
    expect(await recall(owner)).toEqual(expect.arrayContaining([added, confirmed, loose]));
    const seen = await recall(other);
    expect(seen).toEqual(expect.arrayContaining([confirmed, loose]));
    expect(seen).not.toContain(added);
  });

  it('T-894 AC 3: a match is never written for a job the person cannot see', async () => {
    const owner = await user();
    const other = await user();
    const mine = await board(false);
    await q('INSERT INTO user_boards (user_id, board_id) VALUES ($1, $2)', [owner.user, mine]);
    const added = await job(mine);
    await save(owner, [added]);
    await save(other, [added]);
    expect(await matched(owner.profile)).toEqual([added]);
    expect(await matched(other.profile)).toEqual([]);
  });

  it('T-894 AC 3: the queue leaves out a match whose board stopped being visible', async () => {
    const owner = await user();
    const mine = await board(false);
    await q('INSERT INTO user_boards (user_id, board_id) VALUES ($1, $2)', [owner.user, mine]);
    const added = await job(mine);
    await save(owner, [added]);
    const list = () =>
      withUserTx(db, owner.user, (tx) =>
        loadQueueCandidates(tx, owner.user, owner.profile, new Date()),
      );
    expect((await list()).map((c) => c.jobId)).toContain(added);
    await q('DELETE FROM user_boards WHERE user_id = $1', [owner.user]);
    expect((await list()).map((c) => c.jobId)).not.toContain(added);
  });

  it('T-894 AC 3: a basic job on an unconfirmed board is marked for the person who added it, for nobody else', async () => {
    const owner = await user();
    const other = await user();
    const mine = await board(false);
    await q('INSERT INTO user_boards (user_id, board_id) VALUES ($1, $2)', [owner.user, mine]);
    const added = await job(mine);
    const confirmed = await job(await board(true));
    await q("UPDATE jobs SET enrich_level = 'basic' WHERE id IN ($1, $2)", [added, confirmed]);
    const mark = (userId: string) =>
      withSystemTx(worker, { scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, (tx) =>
        markBasicForUpgrade(tx, [title], 50, userId),
      );
    const forOther = await mark(other.user);
    expect(forOther).toContain(confirmed);
    expect(forOther).not.toContain(added);
    await q("UPDATE jobs SET enrich_status = 'done' WHERE id IN ($1, $2)", [added, confirmed]);
    const forOwner = await mark(owner.user);
    expect(forOwner).toContain(added);
  });

  it('T-894 AC 3: a match on a copy never moves onto an original on a board the person cannot see', async () => {
    const who = await user();
    const original = await job(await board(false));
    const copy = await job(await board(true));
    await save(who, [copy]);
    // The posting became a copy afterwards (a later dedupe pass).
    await q('UPDATE jobs SET duplicate_of = $2 WHERE id = $1', [copy, original]);
    // The next save runs the clean-up that folds a copy into its original.
    await save(who, []);
    expect(await matched(who.profile)).toEqual([copy]);
    // Where the person may see the original, the same clean-up moves the match.
    await q(
      'INSERT INTO user_boards (user_id, board_id) SELECT $1, board_id FROM jobs WHERE id = $2',
      [who.user, original],
    );
    await save(who, []);
    expect(await matched(who.profile)).toEqual([original]);
  });

  it('T-894 AC 3: two copies of an original the person cannot see both keep their match, and a skip on the second reaches the original once they can see it', async () => {
    const who = await user();
    const original = await job(await board(false));
    const [first, second] = [await job(await board(true)), await job(await board(true))];
    await save(who, [first, second]);
    await q('UPDATE jobs SET duplicate_of = $2 WHERE id = ANY ($1::uuid[])', [
      [first, second],
      original,
    ]);
    await q("UPDATE matches SET status = 'skipped', skipped_at = now() WHERE job_id = $1", [
      second,
    ]);
    await save(who, []);
    expect((await matched(who.profile)).sort()).toEqual([first, second].sort());
    await q(
      'INSERT INTO user_boards (user_id, board_id) SELECT $1, board_id FROM jobs WHERE id = $2',
      [who.user, original],
    );
    await save(who, [original]);
    expect(await matched(who.profile)).toEqual([original]);
    const status = await q<{ status: string }>(
      'SELECT status FROM matches WHERE profile_id = $1 AND job_id = $2',
      [who.profile, original],
    );
    expect(status[0]?.status).toBe('skipped');
  });
});
