/**
 * T-952 on real Postgres: a user meets one role once, however often it is posted. The dedupe pass
 * sets `jobs.duplicate_of`; matching, the queue and the send steps follow it.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { loadAutoApplication, loadSubmitFacts } from './submit-facts.js';
import { saveMatches, titleCandidates, type ScoredResult } from './match-repo.js';
import { loadQueueCandidates } from './queue.js';
import { loadShelf, unskipMatch } from './queue-shelf.js';
import { hasApplicationForRole, roleSentElsewhere } from './role.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  insertTestSnapshot,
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

describe.skipIf(DATABASE_URL === undefined)('one match per role (T-952)', () => {
  let tdb: TestDatabase;
  let db: Database;
  let title = '';
  let company = '';
  let n = 0;

  const q = async <T extends object = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
  ) => (await tdb.pool.query<T & Record<string, unknown>>(text, values)).rows;
  const one = async (text: string, values: unknown[] = []): Promise<string> => {
    const id = (await q<{ id: string }>(text, values))[0]?.id;
    if (id === undefined) throw new Error('no row');
    return id;
  };
  const job = (): Promise<string> =>
    one(
      `INSERT INTO jobs (title, title_id, company_id, terms_flags, content_hash, enrich_status,
                         enrich_level, enriched_at, last_seen_at)
       VALUES ('Engineer', $1, $2, $3::jsonb, $4, 'done', 'full', now(), now()) RETURNING id`,
      [title, company, TERMS, randomUUID()],
    );
  const copyOf = (id: string, root: string) =>
    q('UPDATE jobs SET duplicate_of = $2 WHERE id = $1', [id, root]);
  const user = async (): Promise<{ user: string; profile: string }> => {
    n += 1;
    const u = await one('INSERT INTO users (workos_user_id, email) VALUES ($1, $2) RETURNING id', [
      `w_role_${String(n)}`,
      `role${String(n)}@x.test`,
    ]);
    const profile = await one(
      "INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id",
      [u],
    );
    return { user: u, profile };
  };
  const scored = (jobId: string, score = 0.8) => ({
    jobId,
    result: {
      status: 'scored',
      score,
      raw: score,
      components: {},
      knockouts: [],
      unknowns: [],
      explanation: 'x',
      weightsVersion: 'fit-w1',
    } as unknown as ScoredResult,
    lane: { lane: 'one_tap' as const, reasons: [], policyVersion: 'lane-v1' },
  });
  const save = (who: { user: string; profile: string }, jobs: readonly string[]) =>
    withUserTx(db, who.user, (tx) =>
      saveMatches(
        tx,
        who.user,
        who.profile,
        jobs.map((j) => scored(j)),
        [],
      ),
    );
  const matchRows = (profile: string) =>
    q<{ job_id: string; status: string; skip_reason: string | null }>(
      'SELECT job_id, status, skip_reason FROM matches WHERE profile_id = $1 ORDER BY job_id',
      [profile],
    );
  /** Applications start in `queued`; each step is then recorded the way the state machine would. */
  const app = async (
    who: { user: string; profile: string },
    jobId: string,
    steps: readonly (readonly [event: string, to: string])[] = [],
    matchId?: string,
  ): Promise<string> => {
    const client = await tdb.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO applications (user_id, profile_id, job_id, match_id, state, lane, ats, idempotency_key)
         VALUES ($1, $2, $3, $4, 'queued', 'one_tap', 'greenhouse', $5) RETURNING id`,
        [who.user, who.profile, jobId, matchId ?? null, randomUUID()],
      );
      const id = rows[0]?.id as string;
      let from = 'queued';
      // One transaction per step, so every event has its own timestamp, as in production.
      await client.query('COMMIT');
      for (const [event, to] of steps) {
        await client.query('BEGIN');
        if (to === 'submitted') await insertTestSnapshot(client, who.user, id);
        await client.query("SELECT set_config('app.state_transition', $1, true)", [id]);
        await client.query('UPDATE applications SET state = $2 WHERE id = $1', [id, to]);
        await client.query(
          'INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor) VALUES ($1, $2, $3, $4, $5, $6)',
          [who.user, id, from, to, event, 'system'],
        );
        from = to;
        await client.query('COMMIT');
      }
      return id;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    const fam = await one(
      "INSERT INTO title_families (name, track) VALUES ('Role', 'tech') RETURNING id",
    );
    title = await one(
      "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('Role Engineer', 'role engineer', $1) RETURNING id",
      [fam],
    );
    company = await one("INSERT INTO companies (name) VALUES ('Role Co') RETURNING id");
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-952 AC 1: two postings of one role give one match', async () => {
    const who = await user();
    const first = await job();
    const second = await job();
    await copyOf(second, first);
    const ids = await withUserTx(db, who.user, (tx) => titleCandidates(tx, [title], 500, who.user));
    expect(ids).toContain(first);
    expect(ids).not.toContain(second);
    // Even when a copy is scored, it is not stored.
    await save(who, [first, second]);
    expect((await matchRows(who.profile)).map((r) => r.job_id)).toEqual([first]);
  });

  it('T-952 AC 2: a skip on either copy applies to the role', async () => {
    // The user skipped a posting that only later turned out to be a copy of one already matched.
    const a = await user();
    const root = await job();
    const copy = await job();
    await save(a, [root, copy]);
    await q(
      "UPDATE matches SET status = 'skipped', skip_reason = 'wrong_level' WHERE job_id = $1",
      [copy],
    );
    await copyOf(copy, root);
    await save(a, [root]);
    expect(await matchRows(a.profile)).toEqual([
      { job_id: root, status: 'skipped', skip_reason: 'wrong_level' },
    ]);

    // The original was never matched: the skipped match moves to it and survives rescoring.
    const b = await user();
    const root2 = await job();
    const copy2 = await job();
    await save(b, [copy2]);
    await q(
      "UPDATE matches SET status = 'skipped', skip_reason = 'wrong_level' WHERE job_id = $1",
      [copy2],
    );
    await copyOf(copy2, root2);
    await save(b, [root2]);
    expect(await matchRows(b.profile)).toEqual([
      { job_id: root2, status: 'skipped', skip_reason: 'wrong_level' },
    ]);
  });

  it('T-852 AC 2: a save and a skip on copies both reach the match that moves to the original', async () => {
    const rows = (profile: string) =>
      q<{ job_id: string; status: string; skip_reason: string | null; saved: boolean }>(
        `SELECT job_id, status, skip_reason, saved_at IS NOT NULL AS saved
         FROM matches WHERE profile_id = $1`,
        [profile],
      );
    const merge = async (second: string) => {
      const who = await user();
      const root = await job();
      const copyA = await job();
      const copyB = await job();
      await save(who, [copyA, copyB]);
      await q('UPDATE matches SET saved_at = now() WHERE job_id = $1', [copyB]);
      if (second !== '') await q(second, [copyA]);
      await copyOf(copyA, root);
      await copyOf(copyB, root);
      await save(who, [root]);
      return { root, rows: await rows(who.profile) };
    };
    const saved = await merge('');
    expect(saved.rows).toEqual([
      { job_id: saved.root, status: 'scored', skip_reason: null, saved: true },
    ]);
    const both = await merge(
      `UPDATE matches SET status = 'skipped', skip_reason = 'wrong_level', skipped_at = now()
       WHERE job_id = $1`,
    );
    expect(both.rows).toEqual([
      { job_id: both.root, status: 'skipped', skip_reason: 'wrong_level', saved: true },
    ]);
  });

  it('T-852 AC 2: a skip with no time recorded still shows and can be undone', async () => {
    const who = await user();
    await save(who, [await job()]);
    const id = await one(
      `UPDATE matches SET status = 'skipped', skipped_at = NULL WHERE profile_id = $1 RETURNING id`,
      [who.profile],
    );
    const shelf = () =>
      withUserTx(db, who.user, (tx) => loadShelf(tx, who.user, who.profile, 'skipped', new Date()));
    expect((await shelf()).map((r) => r.matchId)).toEqual([id]);
    expect(await withUserTx(db, who.user, (tx) => unskipMatch(tx, who.user, id, new Date()))).toBe(
      true,
    );
    expect(await shelf()).toEqual([]);
  });

  it('T-852 AC 1: the card shows pay too large for the old 32-bit columns', async () => {
    const who = await user();
    const big = await job();
    await q(
      `UPDATE jobs SET pay_min = 3000000000, pay_max = 4000000000, comp_currency = 'USD'
        WHERE id = $1`,
      [big],
    );
    await save(who, [big]);
    await q('UPDATE matches SET saved_at = now() WHERE profile_id = $1', [who.profile]);
    const saved = await withUserTx(db, who.user, (tx) =>
      loadShelf(tx, who.user, who.profile, 'saved', new Date()),
    );
    expect(saved[0]?.facts.pay).toMatchObject({ min: 3000000000, max: 4000000000 });
  });

  it('T-852 AC 2: the saved list leaves out a role applied to through another copy', async () => {
    const who = await user();
    const root = await job();
    const copy = await job();
    await save(who, [root]);
    await q('UPDATE matches SET saved_at = now() WHERE profile_id = $1', [who.profile]);
    await copyOf(copy, root);
    await app(who, copy);
    const saved = await withUserTx(db, who.user, (tx) =>
      loadShelf(tx, who.user, who.profile, 'saved', new Date()),
    );
    expect(saved).toEqual([]);
  });

  it('T-952 AC 2: an application on either copy hides the role and blocks a second one', async () => {
    const who = await user();
    const root = await job();
    const copy = await job();
    await save(who, [root, copy]);
    const copyMatch = await one('SELECT id FROM matches WHERE job_id = $1 AND profile_id = $2', [
      copy,
      who.profile,
    ]);
    await app(who, copy, [], copyMatch);
    await copyOf(copy, root);
    await save(who, [root]);
    // The copy's match stays, because an application points at it; the queue shows neither.
    expect((await matchRows(who.profile)).map((r) => r.job_id).sort()).toEqual([root, copy].sort());
    const queue = await withUserTx(db, who.user, (tx) =>
      loadQueueCandidates(tx, who.user, who.profile, new Date()),
    );
    expect(queue).toEqual([]);
    expect(await withUserTx(db, who.user, (tx) => hasApplicationForRole(tx, who.user, root))).toBe(
      true,
    );
    expect(await withUserTx(db, who.user, (tx) => hasApplicationForRole(tx, who.user, copy))).toBe(
      true,
    );
    // Another user is not affected.
    const other = await user();
    expect(
      await withUserTx(db, other.user, (tx) => hasApplicationForRole(tx, other.user, root)),
    ).toBe(false);
  });

  it('T-952 AC 3: a send for a role already sent through another copy is refused', async () => {
    const who = await user();
    const root = await job();
    const copy = await job();
    await copyOf(copy, root);
    const sent = await app(who, root, [['start_submit', 'submitting']]);
    const draft = await app(who, copy, [['route_to_lane', 'auto_ready']]);
    expect(await withUserTx(db, who.user, (tx) => roleSentElsewhere(tx, draft))).toBe(true);
    // The application that went out is not blocked by itself.
    expect(await withUserTx(db, who.user, (tx) => roleSentElsewhere(tx, sent))).toBe(false);
    const facts = await withUserTx(db, who.user, (tx) => loadSubmitFacts(tx, who.user, draft));
    expect(facts?.roleSent).toBe(true);
    const auto = await withUserTx(db, who.user, (tx) => loadAutoApplication(tx, who.user, draft));
    expect(auto?.roleSent).toBe(true);
  });

  it.each([
    [
      'a retry pending',
      [
        ['start_submit', 'submitting'],
        ['submit_failed_retryable', 'failed_retryable'],
      ],
    ],
    [
      'an interrupted submit',
      [
        ['start_submit', 'submitting'],
        ['submit_interrupted', 'needs_you'],
      ],
    ],
    [
      'a withdrawal after the submit',
      [
        ['start_submit', 'submitting'],
        ['withdraw', 'withdrawn'],
      ],
    ],
    [
      'a final failure after the click',
      [
        ['start_submit', 'submitting'],
        ['submit_failed_final', 'failed_final'],
      ],
    ],
    ['a submit the user recorded themselves', [['mark_submitted_manually', 'submitted']]],
  ] as const)(
    'T-952 AC 3: a sibling with %s still refuses the other copy',
    async (_name, steps) => {
      const who = await user();
      const root = await job();
      const copy = await job();
      await copyOf(copy, root);
      await app(who, root, steps);
      const draft = await app(who, copy, [['route_to_lane', 'auto_ready']]);
      expect(await withUserTx(db, who.user, (tx) => roleSentElsewhere(tx, draft))).toBe(true);
    },
  );

  it('T-952 AC 3: a recorded submit counts unless an undo came after the latest one', async () => {
    const who = await user();
    const root = await job();
    const copy = await job();
    await copyOf(copy, root);
    const mark = ['mark_submitted_manually', 'submitted'] as const;
    const undo = ['undo_observed_submit', 'awaiting_review'] as const;
    const draft = await app(who, copy, [['route_to_lane', 'auto_ready']]);
    const refused = () => withUserTx(db, who.user, (tx) => roleSentElsewhere(tx, draft));
    await app(who, root, [mark, undo]);
    expect(await refused()).toBe(false);
    // The user records the submit again after the undo: it counts again.
    await app(who, root, [mark, undo, mark]);
    expect(await refused()).toBe(true);
  });

  it('T-952 AC 3: nothing was sent, so nothing is refused', async () => {
    const who = await user();
    const root = await job();
    const copy = await job();
    await copyOf(copy, root);
    // Still in review, or withdrawn before any submit.
    await app(who, root, [['route_to_lane', 'awaiting_review']]);
    await app(who, root, [['withdraw', 'withdrawn']]);
    const draft = await app(who, copy, [['route_to_lane', 'auto_ready']]);
    expect(await withUserTx(db, who.user, (tx) => roleSentElsewhere(tx, draft))).toBe(false);
  });
});
