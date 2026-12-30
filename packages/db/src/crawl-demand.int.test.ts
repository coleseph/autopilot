/**
 * T-823 (migration 0126) on real Postgres 16: `app_crawl_board_demand` answers yes or no for one
 * board, only inside system scope `discovery`, and opens nothing else to the crawl worker.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';
import { TEST_TERMS_FLAGS } from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-823 board demand (definer function)', () => {
  let tdb: TestDatabase;
  let wanted = '';
  let plain = '';
  const one = async (text: string, args: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const board = (slug: string): Promise<string> =>
      one("INSERT INTO company_boards (ats, slug) VALUES ('greenhouse', $1) RETURNING id", [slug]);
    wanted = await board('t823-wanted');
    plain = await board('t823-plain');
    const family = await one(
      "INSERT INTO title_families (name, track) VALUES ('T-823 db', 'tech') RETURNING id",
    );
    const title = await one(
      "INSERT INTO title_catalog (title, normalized, family_id) VALUES ('T-823 SRE', 't-823 sre', $1) RETURNING id",
      [family],
    );
    for (const b of [wanted, plain]) {
      await tdb.pool.query(
        'INSERT INTO jobs (title, terms_flags, board_id, title_id) VALUES ($1, $2, $3, $4)',
        ['SRE', JSON.stringify(TEST_TERMS_FLAGS), b, b === wanted ? title : null],
      );
    }
    const user = await one(
      `INSERT INTO users (id, workos_user_id, email)
       VALUES (gen_random_uuid(), 'wos_t823_db', 't823-db@example.test') RETURNING id`,
    );
    const profile = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'P', true) RETURNING id",
      [user],
    );
    await tdb.pool.query(
      'INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)',
      [user, profile, title],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const ask = (board: string | null, scope: string | null, userId: string | null = null) =>
    asRole(tdb.pool, 'autopilot_worker', userId, async (c) => {
      if (scope !== null) await c.query("SELECT set_config('app.system_scope', $1, true)", [scope]);
      const r = await c.query<{ d: boolean }>('SELECT app_crawl_board_demand($1) AS d', [board]);
      return r.rows[0]?.d;
    });

  it('T-823 AC 4: says yes for a board with a targeted open job and no for the others', async () => {
    expect(await ask(wanted, 'discovery')).toBe(true);
    expect(await ask(plain, 'discovery')).toBe(false);
    expect(await ask(null, 'discovery')).toBe(false);
    // A closed job is no demand.
    await tdb.pool.query('UPDATE jobs SET closed_at = now() WHERE board_id = $1', [wanted]);
    expect(await ask(wanted, 'discovery')).toBe(false);
    await tdb.pool.query('UPDATE jobs SET closed_at = NULL WHERE board_id = $1', [wanted]);
    // An archived profile is no demand.
    await tdb.pool.query('UPDATE profiles SET archived_at = now()');
    expect(await ask(wanted, 'discovery')).toBe(false);
    await tdb.pool.query('UPDATE profiles SET archived_at = NULL');
    expect(await ask(wanted, 'discovery')).toBe(true);
  });

  it('refuses every caller outside system scope discovery', async () => {
    await expect(ask(wanted, null)).rejects.toThrow(/system scope discovery/u);
    await expect(ask(wanted, 'enrichment')).rejects.toThrow(/system scope discovery/u);
    await expect(
      asRole(tdb.pool, 'autopilot_app', null, (c) =>
        c.query('SELECT app_crawl_board_demand($1)', [wanted]),
      ),
    ).rejects.toThrow(/permission denied/u);
  });

  it('leaves the tables behind the answer closed to the worker, also after a call', async () => {
    const count = (table: string) =>
      asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'discovery', true)");
        await c.query('SELECT app_crawl_board_demand($1)', [wanted]);
        const gate = await c.query<{ g: string }>(
          "SELECT current_setting('app.crawl_demand', true) || current_setting('app.enrich_demand', true) AS g",
        );
        expect(gate.rows[0]?.g ?? '').toBe('');
        return (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.n;
      });
    expect(await count('profile_titles')).toBe(0);
    expect(await count('profiles')).toBe(0);
    await expect(count('applications')).resolves.toBe(0);
  });
});
