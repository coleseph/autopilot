/**
 * T-865 part 3b on real Postgres: the sample jobs of the start page come from one view that holds
 * facts about a posting and no text, shows no hidden role, and is the only thing besides
 * `start_roles` that the count role may read (D6, D7).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import { seedJobSearch } from './__tests__/seed-job-search.js';
import type { DataAccessHandle } from './access.js';
import { startCandidates, startCards } from './start-count.js';

const T1 = randomUUID();
const NONE = { titles: [T1], places: [], states: [], wish: null, lowered: null } as const;

describe.skipIf(DATABASE_URL === undefined)('T-865 the sample job view', () => {
  let tdb: TestDatabase;
  let api: DataAccessHandle;
  let roles: string[] = [];
  const q = async (text: string, params: unknown[] = []) =>
    (await tdb.pool.query(text, params)).rows as Record<string, unknown>[];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    api = await loginDataAccess(tdb, 'app');
    await seedJobSearch(tdb.pool, { roles: 12, places: 3, companies: 4 });
    roles = (await q('SELECT role_id::text FROM job_search ORDER BY role_id')).map(
      (r) => r.role_id as string,
    );
    // Ten roles of the title, listed one day apart; the second is hidden, the third has no title.
    for (const [i, id] of roles.slice(0, 10).entries()) {
      await q(
        `INSERT INTO start_roles (role_id, title_id, refuses_sponsor, needs_us_person, needs_clearance,
           mode, remote_us, in_us, first_listed_at, hidden)
         VALUES ($1, $2, false, false, false, 'remote', true, true, now() - $3::int * interval '1 day', $4)`,
        [id, i === 2 ? null : T1, i, i === 1],
      );
    }
  });
  afterAll(async () => {
    await api.close();
    await tdb.drop();
  });

  it('T-865 D6: the view belongs to the migrator, whose column grants are enough, and the count role reaches only the view', async () => {
    const owner = await q(
      "SELECT pg_get_userbyid(relowner) AS owner FROM pg_class WHERE relname = 'start_role_cards'",
    );
    expect(owner).toEqual([{ owner: 'autopilot_migrator' }]);
    // The count role reads through the view, so the grants above were enough (the reads in this file).
    const read = await api.withStartCountTx((tx) => startCards(tx, roles.slice(0, 1)));
    expect(read.length).toBe(1);
    // Other features grant the migrator more columns of jobs, so what matters is what the count role
    // can reach: the view's columns and nothing of jobs itself.
    for (const column of ['description_text', 'canonical_url', 'location', 'title']) {
      const rows = await q(
        "SELECT has_column_privilege('autopilot_start_count', 'jobs', $1, 'SELECT') AS ok",
        [column],
      );
      expect(rows[0]?.ok, `jobs.${column}`).toBe(false);
    }
    // The owner has column grants only, never the whole table.
    const whole = await q(
      "SELECT has_table_privilege('autopilot_migrator', 'jobs', 'SELECT') AS ok",
    );
    expect(whole[0]?.ok).toBe(false);
  });

  it('T-865 D6: a card has the title, company, place, pay and date of the posting', async () => {
    const [card] = await api.withStartCountTx((tx) => startCards(tx, [roles[0] as string]));
    const job = (await q(
      `SELECT j.title, c.name AS company FROM job_search s JOIN jobs j ON j.id = s.primary_job_id
         JOIN companies c ON c.id = s.company_id WHERE s.role_id = $1`,
      [roles[0]],
    )) as { title: string; company: string }[];
    expect(card).toMatchObject({ id: roles[0], title: job[0]?.title, company: job[0]?.company });
    expect(card?.place).toMatch(/^Place \d+, X$/);
    expect(new Date(card?.postedAt ?? '').getTime()).toBeLessThan(Date.now());
  });

  it('T-865 D6: a hidden role and a role without a catalogue title have no card', async () => {
    const cards = await api.withStartCountTx((tx) => startCards(tx, roles.slice(0, 4)));
    expect(cards.map((c) => c.id)).toEqual([roles[0], roles[3]]);
  });

  it('T-865 D6: cards come in the order asked for, and only yearly dollars are shown as pay', async () => {
    const asked = [roles[5], roles[4], roles[0]] as string[];
    const cards = await api.withStartCountTx((tx) => startCards(tx, asked));
    expect(cards.map((c) => c.id)).toEqual(asked);
    await q(
      `UPDATE job_search SET pay_min_annual = 100000, pay_max_annual = 120000, pay_currency = 'USD' WHERE role_id = $1`,
      [roles[0]],
    );
    await q(
      `UPDATE job_search SET pay_min_annual = 100000, pay_max_annual = 120000, pay_currency = 'EUR' WHERE role_id = $1`,
      [roles[4]],
    );
    const [usd, eur] = await api.withStartCountTx((tx) =>
      startCards(tx, [roles[0] as string, roles[4] as string]),
    );
    expect(usd).toMatchObject({ payMin: 100000, payMax: 120000 });
    expect(eur).toMatchObject({ payMin: null, payMax: null });
  });

  it('T-865 D6: the candidates are the newest roles first, never a hidden one, at most the limit', async () => {
    const all = await api.withStartCountTx((tx) => startCandidates(tx, NONE, 200));
    expect(all.map((c) => c.roleId)).toEqual([0, 3, 4, 5, 6, 7, 8, 9].map((i) => roles[i]));
    const two = await api.withStartCountTx((tx) => startCandidates(tx, NONE, 2));
    expect(two.map((c) => c.roleId)).toEqual([roles[0], roles[3]]);
  });

  it('T-865 D7: the role reads the view and start_roles, never a posting table', async () => {
    const denied = async (sql: string) =>
      api
        .withStartCountTx((tx) => tx.execute(sql as never))
        .then(
          () => 'no error',
          (e: unknown) =>
            String(
              (e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code,
            ),
        );
    expect(await denied('SELECT count(*) FROM start_role_cards')).toBe('no error');
    for (const t of ['jobs', 'job_search', 'companies', 'geo_places'])
      expect(await denied(`SELECT 1 FROM ${t} LIMIT 1`), t).toBe('42501');
    const cols = await q(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'start_role_cards' ORDER BY ordinal_position`,
    );
    expect(cols.map((c) => c.column_name)).toEqual([
      'role_id',
      'title',
      'company',
      'place',
      'pay_min',
      'pay_max',
      'posted_at',
    ]);
  });
});
