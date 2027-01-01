/**
 * T-821 on real Postgres 16: what operators see of the detail queue, the pass that moves wanted
 * details to the front, and an idle lane's sleep while a host is held.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { detailBacklog, promoteWantedDetails } from './crawl-detail-gauges.js';
import { enqueueDetails, type DetailReason } from './crawl-detail.js';
import { holdHost } from './crawl-hold.js';
import { nextDueAt } from './crawl-lanes.js';
import { ensureJobSources, upsertDiscoveredJobs } from './discovery.js';
import * as publicSurface from './index.js';
import type { Tx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  TEST_TERMS_FLAGS,
  type TestDatabase,
} from './__tests__/db.js';

const T0 = new Date('2027-01-05T10:00:00.000Z');
const hours = (n: number): Date => new Date(T0.getTime() + n * 3_600_000);

describe('T-821 the package surface', () => {
  it('exports the fenced detail commit and refusal, never the writers inside them', () => {
    // The real exports, so that a name which reaches index.ts through another file counts too.
    const names = Object.keys(publicSurface);
    // The only ways to write a detail or pause a board from the detail loop.
    expect(names).toContain('commitDetailBatch');
    expect(names).toContain('refuseDetailBatch');
    for (const inner of ['settleJob', 'applyResult', 'pauseBoardFromDetail', 'endRow', 'freeRows'])
      expect(names).not.toContain(inner);
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-821 detail queue gauges (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: Awaited<ReturnType<typeof loginDataAccess>>;
  let sourceId = '';
  const sys = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    data.withSystemTx({ scope: 'discovery', reason: 'test', trace: testTraceOrigin() }, fn);
  const one = async (text: string, args: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const addBoard = (ats: string, slug: string): Promise<string> =>
    one('INSERT INTO company_boards (ats, slug) VALUES ($1, $2) RETURNING id', [ats, slug]);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM applications');
    await tdb.pool.query('DELETE FROM jobs');
    await tdb.pool.query('DELETE FROM crawl_host_holds');
    await tdb.pool.query('DELETE FROM company_boards');
    sourceId = (
      await sys((tx) =>
        ensureJobSources(tx, [
          {
            key: TEST_TERMS_FLAGS.source,
            name: 'Fixture',
            terms: TEST_TERMS_FLAGS,
            licenceNote: 'test',
          },
        ]),
      )
    ).get(TEST_TERMS_FLAGS.source) as string;
  });

  /** Stores postings `ids` on a board and queues their details at `now`. */
  const list = (
    boardId: string,
    ids: readonly string[],
    reason: DetailReason,
    now: Date,
    wanted = false,
  ): Promise<void> =>
    sys(async (tx) => {
      await upsertDiscoveredJobs(tx, {
        sourceId,
        boardId,
        jobs: ids.map((id) => ({
          externalId: id,
          canonicalUrl: `https://boards.example/x/${id}`,
          title: `Engineer ${id}`,
          descriptionText: 'Build things',
          termsFlags: TEST_TERMS_FLAGS,
          listingHash: `h-${id}`,
        })),
      });
      await enqueueDetails(tx, {
        boardId,
        sourceId,
        now,
        entries: ids.map((id) => ({
          externalId: id,
          listingHash: `h-${id}`,
          ref: { v: 1, slug: 'x', id },
          reason,
          ...(wanted ? { wanted: true } : {}),
        })),
      });
    });

  it('counts only details that can be claimed: a paused board and a held host raise nothing', async () => {
    const open = await addBoard('greenhouse', 'open');
    const paused = await addBoard('greenhouse', 'paused');
    const held = await addBoard('lever', 'held');
    await list(open, ['a1', 'a2'], 'new', hours(-3));
    await list(open, ['a3'], 'sweep', hours(-10));
    await list(open, ['a4'], 'changed', hours(-1), true);
    await list(paused, ['p1'], 'new', hours(-200));
    await list(held, ['h1'], 'sweep', hours(-400));
    await tdb.pool.query(
      "UPDATE company_boards SET paused_until = $2, paused_reason = 'bot_check' WHERE id = $1",
      [paused, hours(24)],
    );
    const heldHost = await one('SELECT host_key AS id FROM company_boards WHERE id = $1', [held]);
    await sys((tx) =>
      holdHost(tx, {
        hostKey: heldHost,
        until: hours(1),
        reason: 'hourly_cap',
        setBy: 'test',
        now: T0,
      }),
    );

    expect(await sys((tx) => detailBacklog(tx, T0))).toEqual([
      {
        lane: 'ats_feed',
        waiting: 4,
        oldestWantedAgeS: 3_600,
        oldestNewAgeS: 3 * 3_600,
        oldestSweepAgeS: 10 * 3_600,
      },
    ]);
    // The hold ends and the pause is lifted: their rows count again.
    await tdb.pool.query(
      'UPDATE company_boards SET paused_until = NULL, paused_reason = NULL WHERE id = $1',
      [paused],
    );
    expect(await sys((tx) => detailBacklog(tx, hours(2)))).toEqual([
      {
        lane: 'ats_feed',
        waiting: 6,
        oldestWantedAgeS: 3 * 3_600,
        oldestNewAgeS: 202 * 3_600,
        oldestSweepAgeS: 402 * 3_600,
      },
    ]);
  });

  it('moves a detail to the front when its title is wanted or an application is under way', async () => {
    const board = await addBoard('greenhouse', 'acme');
    await list(board, ['t1', 'app1', 'plain'], 'sweep', T0);
    const family = await one(
      "INSERT INTO title_families (name, track) VALUES ('T-821 db', 'tech') RETURNING id",
    );
    const title = await one(
      "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('T-821 SRE', 't-821 sre', $1) RETURNING id",
      [family],
    );
    await tdb.pool.query("UPDATE jobs SET title_id = $1 WHERE external_id = 't1'", [title]);
    const user = await one(
      `INSERT INTO users (id, workos_user_id, email)
       VALUES (gen_random_uuid(), 'wos_t821_db', 't821-db@example.test') RETURNING id`,
    );
    const profile = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'P', true) RETURNING id",
      [user],
    );
    await tdb.pool.query(
      'INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)',
      [user, profile, title],
    );
    await tdb.pool.query(
      `INSERT INTO applications (user_id, job_id, state, lane, ats)
       SELECT $1, id, 'queued', 'one_tap', 'greenhouse' FROM jobs WHERE external_id = 'app1'`,
      [user],
    );
    const priorities = async (): Promise<Record<string, number>> =>
      Object.fromEntries(
        (
          await tdb.pool.query<{ external_id: string; priority: number }>(
            `SELECT j.external_id, q.priority FROM posting_detail_queue q
               JOIN jobs j ON j.id = q.job_id`,
          )
        ).rows.map((r) => [r.external_id, r.priority]),
      );

    expect(await priorities()).toEqual({ t1: 3, app1: 3, plain: 3 });
    // Three rows are less than a window: the pass saw the whole queue and starts over next time.
    expect(await sys((tx) => promoteWantedDetails(tx))).toEqual({ moved: 2, next: null });
    expect(await priorities()).toEqual({ t1: 0, app1: 0, plain: 3 });
    // Nothing is left to move, so the next pass changes nothing and wakes nobody.
    expect(await sys((tx) => promoteWantedDetails(tx))).toEqual({ moved: 0, next: null });
  });

  it('walks the queue one window at a time and starts over at its end', async () => {
    const board = await addBoard('greenhouse', 'walk');
    await list(board, ['w1', 'w2', 'w3', 'w4', 'w5'], 'new', T0);
    const ids = (
      await tdb.pool.query<{ job_id: string }>(
        'SELECT job_id FROM posting_detail_queue ORDER BY job_id',
      )
    ).rows.map((r) => r.job_id);
    const pass = (after: string | null) =>
      asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'discovery', true)");
        const r = await c.query<{ moved: number; next_after: string | null }>(
          'SELECT moved, next_after FROM app_promote_wanted_details($1, 2)',
          [after],
        );
        return r.rows[0]?.next_after ?? null;
      });
    expect(await pass(null)).toBe(ids[1]);
    expect(await pass(ids[1] ?? null)).toBe(ids[3]);
    // One row is left: a short window is the end of the queue.
    expect(await pass(ids[3] ?? null)).toBeNull();
  });

  it('refuses the promotion to every caller outside system scope discovery', async () => {
    const call = (scope: string | null, userId: string | null = null): Promise<unknown> =>
      asRole(tdb.pool, 'autopilot_worker', userId, async (c) => {
        if (scope !== null)
          await c.query("SELECT set_config('app.system_scope', $1, true)", [scope]);
        const r = await c.query<{ moved: number }>(
          'SELECT moved FROM app_promote_wanted_details(NULL, 500)',
        );
        return r.rows[0];
      });
    await expect(call(null)).rejects.toThrow(/system scope discovery/u);
    await expect(call('enrichment')).rejects.toThrow(/system scope discovery/u);
    await expect(
      asRole(tdb.pool, 'autopilot_app', null, (c) =>
        c.query('SELECT moved FROM app_promote_wanted_details(NULL, 500)'),
      ),
    ).rejects.toThrow(/permission denied/u);
    expect(await call('discovery')).toEqual({ moved: 0 });
  });

  it('an idle lane sleeps to the end of a host hold, not to a due time it cannot use', async () => {
    const board = await addBoard('greenhouse', 'acme');
    // Never checked, so due at once.
    const due = await sys((tx) => nextDueAt(tx, 'ats_feed', T0));
    expect(due !== null && due.getTime() <= T0.getTime()).toBe(true);
    const host = await one('SELECT host_key AS id FROM company_boards WHERE id = $1', [board]);
    await sys((tx) =>
      holdHost(tx, {
        hostKey: host,
        until: hours(1),
        reason: 'hourly_cap',
        setBy: 'test',
        now: T0,
      }),
    );
    expect(await sys((tx) => nextDueAt(tx, 'ats_feed', T0))).toEqual(hours(1));
    // The hold is over: the board is due again.
    const after = await sys((tx) => nextDueAt(tx, 'ats_feed', hours(2)));
    expect(after !== null && after.getTime() <= hours(2).getTime()).toBe(true);
  });
});
