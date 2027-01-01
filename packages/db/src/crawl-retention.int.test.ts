/**
 * T-950 part 4 (migration 0114) on real Postgres 16: the crawl event log keeps one year and is
 * otherwise append-only, and a board's lane and host follow its page address when that changes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-950 crawl retention and key triggers', () => {
  let tdb: TestDatabase;
  beforeAll(async () => {
    tdb = await createTestDatabase();
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    // The log is append-only: superuser cleanup goes through the purge scope too.
    await tdb.pool.query(
      `BEGIN; SELECT set_config('app.system_scope', 'retention_purge', true);
       DELETE FROM crawl_board_events WHERE created_at < now() - interval '1 year'; COMMIT`,
    );
  });

  const board = async (slug: string): Promise<string> => {
    const r = await tdb.pool.query<{ id: string }>(
      "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id",
      [slug],
    );
    return r.rows[0]?.id ?? '';
  };
  const event = async (boardId: string, ageDays: number): Promise<string> => {
    const r = await tdb.pool.query<{ id: string }>(
      `INSERT INTO crawl_board_events (board_id, kind, pause_count, created_at)
       VALUES ($1, 'resumed', 0, now() - make_interval(days => $2)) RETURNING id`,
      [boardId, ageDays],
    );
    return r.rows[0]?.id ?? '';
  };
  const purge = (id: string, scope: string | null) =>
    asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      if (scope !== null) await c.query("SELECT set_config('app.system_scope', $1, true)", [scope]);
      return (await c.query('DELETE FROM crawl_board_events WHERE id = $1', [id])).rowCount;
    });

  it('T-950 purges an event older than a year, in the retention scope and no other', async () => {
    const b = await board('retain-a');
    const old = await event(b, 400);
    const young = await event(b, 300);
    await expect(purge(old, null)).rejects.toThrow(/append-only/u);
    await expect(purge(old, 'discovery')).rejects.toThrow(/append-only/u);
    expect(await purge(old, 'retention_purge')).toBe(1);
    // A row younger than the register's year is rejected even in the retention scope.
    await expect(purge(young, 'retention_purge')).rejects.toThrow(/append-only/u);
  });

  it('T-950 keeps every event append-only for UPDATE and TRUNCATE, in every scope', async () => {
    const b = await board('retain-b');
    const old = await event(b, 400);
    await expect(
      asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'retention_purge', true)");
        await c.query('UPDATE crawl_board_events SET kind = $1 WHERE id = $2', ['paused', old]);
      }),
    ).rejects.toThrow();
    await expect(tdb.pool.query('TRUNCATE crawl_board_events')).rejects.toThrow(/append-only/u);
  });

  it('T-950 gives a board whose page address changes the lane and host of the new address', async () => {
    const r = await tdb.pool.query<{ id: string }>(
      `INSERT INTO company_boards (ats, slug, url) VALUES ('generic', 'moves', 'https://old.example.test/jobs')
       RETURNING id`,
    );
    const id = r.rows[0]?.id ?? '';
    const keys = async () =>
      (
        await tdb.pool.query<{ crawl_lane: string; host_key: string }>(
          'SELECT crawl_lane, host_key FROM company_boards WHERE id = $1',
          [id],
        )
      ).rows[0];
    expect(await keys()).toEqual({ crawl_lane: 'company_site', host_key: 'old.example.test' });
    await tdb.pool.query('UPDATE company_boards SET url = $2 WHERE id = $1', [
      id,
      'https://new.example.test/careers',
    ]);
    expect(await keys()).toEqual({ crawl_lane: 'company_site', host_key: 'new.example.test' });
    // An update that touches neither input leaves the keys alone.
    await tdb.pool.query('UPDATE company_boards SET failure_count = 1 WHERE id = $1', [id]);
    expect(await keys()).toEqual({ crawl_lane: 'company_site', host_key: 'new.example.test' });
  });

  it('T-828 AC 1: a ledger row is purged after 30 days, in the retention scope and no other', async () => {
    const b = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', 'ledger-age') RETURNING id",
      )
    ).rows[0]?.id as string;
    const add = (seq: number, days: number) =>
      tdb.pool.query(
        `INSERT INTO crawl_board_runs (board_id, lease_seq, ats, outcome, ended_at)
         VALUES ($1, $2, 'greenhouse', 'ok', now() - make_interval(days => $3))`,
        [b, seq, days],
      );
    await add(1, 40);
    await add(2, 10);
    const purge = (seq: number, scope: string | null) =>
      asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        if (scope !== null)
          await c.query("SELECT set_config('app.system_scope', $1, true)", [scope]);
        return (
          await c.query('DELETE FROM crawl_board_runs WHERE board_id = $1 AND lease_seq = $2', [
            b,
            seq,
          ])
        ).rowCount;
      });
    await expect(purge(1, null)).rejects.toThrow(/append-only/u);
    await expect(purge(1, 'discovery')).rejects.toThrow(/append-only/u);
    expect(await purge(1, 'retention_purge')).toBe(1);
    await expect(purge(2, 'retention_purge')).rejects.toThrow(/append-only/u);
  });
});
