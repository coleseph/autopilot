/**
 * T-975 part 1 (docs/design/T-975.md D2 to D4): the card tables, their walls and the card writer.
 * AC 1: a candidate who has not opted in has no card, the card tables hold no user id, and no
 * employer or candidate role can read them. D4: a card is shown only in a group of at least k = 10.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';
import type { Database } from './client.js';
import { refreshCard, refreshCardStats } from './visibility.js';
import { withSystemTx, withUserTx } from './tx.js';

/** The columns this suite reads back. */
interface R {
  n: string;
  id: string;
  column_name: string;
  skill_keys: string[];
}

const ALL = {
  skills: true,
  region: true,
  workModes: true,
  relocationOk: true,
  activeThisMonth: true,
};

describe.skipIf(DATABASE_URL === undefined)('T-975 part 1: cards', () => {
  let tdb: TestDatabase;
  let pool: pg.Pool;
  let app: Database;
  let worker: Database;
  const family = randomUUID();
  const otherFamily = randomUUID();
  let senior: string;
  let n = 0;

  const cardCount = async (): Promise<number> =>
    Number((await pool.query<R>('SELECT count(*) AS n FROM shared_candidate_cards')).rows[0]?.n);

  async function candidate(
    opts: { optIn?: boolean; skills?: string[]; chosen?: object; fam?: string } = {},
  ): Promise<string> {
    const id = randomUUID();
    const i = String(n++);
    await pool.query<R>('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_vis_${i}`,
      `vis${i}@vis.test`,
    ]);
    const profile = (
      await pool.query<R>(
        `INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'main', true) RETURNING id`,
        [id],
      )
    ).rows[0]?.id;
    const title = (
      await pool.query<R>(
        `INSERT INTO title_catalog (title, normalized, family_id, source) VALUES ($1, $1, $2, 'test') RETURNING id`,
        [`Engineer ${i}`, opts.fam ?? family],
      )
    ).rows[0]?.id;
    await pool.query<R>(
      `INSERT INTO profile_titles (user_id, profile_id, title_id, seniority_level_id, priority) VALUES ($1, $2, $3, $4, 1)`,
      [id, profile, title, senior],
    );
    await pool.query<R>(
      `INSERT INTO profile_preferences (user_id, profile_id, locations, work_modes, relocation_ok)
       VALUES ($1, $2, $3::jsonb, ARRAY['remote'], true)`,
      [
        id,
        profile,
        JSON.stringify([
          { text: 'Austin, TX', kind: 'city', city: 'Austin', region: 'TX', country: 'US' },
        ]),
      ],
    );
    for (const s of opts.skills ?? ['Go'])
      await pool.query<R>('INSERT INTO skills (user_id, name) VALUES ($1, $2)', [id, s]);
    if (opts.optIn !== false)
      await pool.query<R>(
        `INSERT INTO candidate_visibility (user_id, status, chosen_facts, opted_in_at, expires_at)
         VALUES ($1, 'active', $2::jsonb, now(), now() + interval '60 days')`,
        [id, JSON.stringify(opts.chosen ?? ALL)],
      );
    return id;
  }
  const refresh = (id: string) => withUserTx(app, id, (tx) => refreshCard(tx, id));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    pool = tdb.pool;
    app = await loginDatabase(tdb, 'app');
    worker = await loginDatabase(tdb, 'worker');
    for (const f of [family, otherFamily])
      await pool.query<R>('INSERT INTO title_families (id, name) VALUES ($1, $2)', [f, `fam-${f}`]);
    senior = String(
      (
        await pool.query<R>(
          `INSERT INTO seniority_levels (key, label, rank, track) VALUES ('senior', 'Senior', 3, 'ic') RETURNING id`,
        )
      ).rows[0]?.id,
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-975 AC 1: a candidate who has not opted in has no card, and the card tables hold no user id', async () => {
    const user = await candidate({ optIn: false });
    expect(await refresh(user)).toEqual({ status: 'inactive' });
    expect(await cardCount()).toBe(0);
    const cols = await pool.query<R>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name IN ('shared_candidate_cards', 'shared_candidate_card_stats')`,
    );
    const names = cols.rows.map((r) => r.column_name);
    expect(names).not.toContain('user_id');
    expect(names.filter((c) => /user|email|name/.test(c))).toEqual([]);
  });

  it('T-975 AC 1: no application, worker or employer role can read or write a card table', async () => {
    for (const role of [
      'autopilot_app',
      'autopilot_worker',
      'autopilot_employer',
      'autopilot_analytics',
    ]) {
      for (const table of ['shared_candidate_cards', 'shared_candidate_card_stats']) {
        await asRole(pool, role as 'autopilot_app', randomUUID(), async (c) => {
          expect(await sqlState(c, `SELECT * FROM ${table}`)).toBe('42501');
          expect(await sqlState(c, `DELETE FROM ${table}`)).toBe('42501');
        });
      }
    }
  });

  it('holds the first nine candidates back and shows all ten together', async () => {
    const users: string[] = [];
    for (let i = 0; i < 9; i++) users.push(await candidate());
    for (const u of users) expect((await refresh(u)).status).toBe('held');
    expect(await cardCount()).toBe(9);
    expect(
      (await pool.query<R>('SELECT count(*) AS n FROM shared_candidate_cards WHERE visible'))
        .rows[0]?.n,
    ).toBe('0');
    const tenth = await candidate();
    const out = await refresh(tenth);
    expect(out.status).toBe('card');
    // The tenth card made the nine held ones visible in the same statement.
    expect(
      (await pool.query<R>('SELECT count(*) AS n FROM shared_candidate_cards WHERE visible'))
        .rows[0]?.n,
    ).toBe('10');
    // A rebuild keeps it visible. Finer detail needs ten cards that already show it (see the PR).
    expect(await refresh(users[0] as string)).toMatchObject({
      status: 'card',
      card: { skillKeys: [] },
    });
  });

  it('a card carries only the chosen facts, no user id and no private field', async () => {
    const user = await candidate({ chosen: { ...ALL, skills: false, region: false } });
    const out = await refresh(user);
    expect(out).toMatchObject({ status: 'card', card: { regionCode: null, skillKeys: [] } });
    const row = (
      await pool.query<R>(
        `SELECT c.* FROM shared_candidate_cards c JOIN candidate_visibility v ON v.card_id = c.card_id WHERE v.user_id = $1`,
        [user],
      )
    ).rows[0];
    expect(row?.skill_keys).toEqual([]);
    expect(JSON.stringify(row)).not.toContain(user);
    expect(JSON.stringify(row)).not.toMatch(/vis\d+@vis\.test|Engineer/);
  });

  it('the writer takes the user from the session: a withdrawn candidate gets no card, and no card exceeds five skills', async () => {
    const user = await candidate({ skills: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] });
    await refresh(user);
    const keys = (
      await pool.query<R>(
        `SELECT cardinality(c.skill_keys) AS n FROM shared_candidate_cards c JOIN candidate_visibility v ON v.card_id = c.card_id WHERE v.user_id = $1`,
        [user],
      )
    ).rows[0];
    expect(Number(keys?.n)).toBeLessThanOrEqual(5);
    await pool.query<R>(`UPDATE candidate_visibility SET status = 'withdrawn' WHERE user_id = $1`, [
      user,
    ]);
    expect(await refresh(user)).toEqual({ status: 'inactive' });
    const left = await pool.query<R>(
      `SELECT 1 FROM candidate_visibility v JOIN shared_candidate_cards c ON c.card_id = v.card_id WHERE v.user_id = $1`,
      [user],
    );
    expect(left.rowCount).toBe(0);
  });

  it('refuses a visible card whose group is under k, whatever the caller passes', async () => {
    const user = await candidate({ fam: otherFamily });
    await asRole(pool, 'autopilot_app', user, async (c) => {
      const card = JSON.stringify({
        roleFamilyId: otherFamily,
        levelBand: 'senior',
        skillKeys: [],
        workModes: [],
      });
      expect(await sqlState(c, 'SELECT app_visibility_write_card($1::jsonb, false)', [card])).toBe(
        '23514',
      );
      expect(
        await sqlState(c, 'SELECT app_visibility_write_card($1::jsonb, true)', [card]),
      ).toBeNull();
      const fine = JSON.stringify({
        roleFamilyId: otherFamily,
        levelBand: 'senior',
        regionCode: 'US/TX',
        skillKeys: [],
      });
      expect(await sqlState(c, 'SELECT app_visibility_write_card($1::jsonb, true)', [fine])).toBe(
        '22023',
      );
      const email = JSON.stringify({
        roleFamilyId: otherFamily,
        levelBand: 'senior',
        skillKeys: ['jane.doe@x.com'],
      });
      expect(await sqlState(c, 'SELECT app_visibility_write_card($1::jsonb, true)', [email])).toBe(
        '22023',
      );
      const bad = JSON.stringify({ roleFamilyId: otherFamily, levelBand: 'ceo', skillKeys: [] });
      expect(await sqlState(c, 'SELECT app_visibility_write_card($1::jsonb, true)', [bad])).toBe(
        '22023',
      );
    });
  });

  it('T-975 skill keys: a key with no letter, over four digits or shaped like a domain is refused, with hold off and on', async () => {
    const user = await candidate({ fam: otherFamily });
    await asRole(pool, 'autopilot_app', user, async (c) => {
      const refused = async (key: string, hold: boolean): Promise<string> => {
        const card = JSON.stringify({
          roleFamilyId: otherFamily,
          levelBand: 'senior',
          skillKeys: [key],
        });
        try {
          await c.query('SAVEPOINT k');
          await c.query('SELECT app_visibility_write_card($1::jsonb, $2)', [card, hold]);
          await c.query('RELEASE SAVEPOINT k');
          return 'accepted';
        } catch (err) {
          await c.query('ROLLBACK TO SAVEPOINT k');
          return (err as Error).message;
        }
      };
      for (const key of [
        '12345',
        'acme.com',
        'jobs.acme.co.uk',
        'acme.com/team',
        'a.io',
        '+1 555 0100 12',
      ])
        for (const hold of [false, true])
          expect(await refused(key, hold), `${key} ${String(hold)}`).toBe('invalid card');
      // A good key passes the key check and meets the next rule: the group is too small.
      expect(await refused('python', false)).toBe('group too small');
    });
  });

  it('the group count matches a filter on region, skills and work mode', async () => {
    const count = async (region: string | null, skills: string[], modes: string[]) =>
      Number(
        (await pool.query(`SELECT set_config('app.user_id', $1, false);`, [randomUUID()]),
        (
          await pool.query<R>(
            `SELECT app_visibility_match_count($1, 'senior', $2, $3, $4, NULL) AS n`,
            [family, region, skills, modes],
          )
        ).rows[0]?.n),
      );
    expect(await count(null, [], [])).toBeGreaterThanOrEqual(10);
    expect(await count('US/TX', [], [])).toBe(await count('US/TX/austin', [], []));
    expect(await count('US/CA', [], [])).toBe(0);
    expect(await count(null, ['rust'], [])).toBe(0);
    expect(await count(null, [], ['onsite'])).toBe(0);
  });

  it('refreshes the counts only in the visibility_stats scope', async () => {
    await expect(withUserTx(app, randomUUID(), (tx) => refreshCardStats(tx))).rejects.toThrow();
    const rows = await withSystemTx(
      worker,
      { scope: 'visibility_stats', reason: 'refresh card counts', trace: testTraceOrigin() },
      (tx) => refreshCardStats(tx),
    );
    expect(rows).toBeGreaterThan(0);
    const total = (
      await pool.query<R>('SELECT sum(card_count) AS n FROM shared_candidate_card_stats')
    ).rows[0]?.n;
    expect(Number(total)).toBe(
      Number(
        (await pool.query<R>('SELECT count(*) AS n FROM shared_candidate_cards WHERE visible'))
          .rows[0]?.n,
      ),
    );
  });
});
