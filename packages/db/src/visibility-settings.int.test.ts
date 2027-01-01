/**
 * T-975 part 3 (docs/design/T-975.md D1, D3, D5, D6): the candidate's opt-in, renewal, withdrawal,
 * the expiry sweep, the reminders and the block-list suggestions.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';
import type { Database } from './client.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  changeVisibility,
  dueReminders,
  expireCards,
  optIn,
  readMyCard,
  readVisibility,
  renewVisibility,
  suggestBlocks,
  withdrawVisibility,
} from './visibility-settings.js';

interface R {
  id: string;
  n: string;
  card_id: string | null;
  status: string;
  reason: string | null;
  reminders_sent: number;
}

const FACTS = {
  skills: false,
  region: true,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};
const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(DATABASE_URL === undefined)('T-975 part 3: the candidate side', () => {
  let tdb: TestDatabase;
  let pool: pg.Pool;
  let app: Database;
  let worker: Database;
  let n = 0;

  async function person(): Promise<string> {
    const id = randomUUID();
    const i = String(n++);
    await pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      id,
      `w_vs_${i}`,
      `vs${i}@vs.test`,
    ]);
    return id;
  }
  async function withProfile(id: string): Promise<void> {
    const family = randomUUID();
    await pool.query('INSERT INTO title_families (id, name) VALUES ($1, $2)', [
      family,
      `f-${family}`,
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
        [`T ${id}`, family],
      )
    ).rows[0]?.id;
    const level = (
      await pool.query<R>(
        `INSERT INTO seniority_levels (key, label, rank, track) VALUES ($1, 'S', 3, 'ic') RETURNING id`,
        [`s-${id}`],
      )
    ).rows[0]?.id;
    await pool.query(
      `INSERT INTO profile_titles (user_id, profile_id, title_id, seniority_level_id, priority) VALUES ($1, $2, $3, $4, 1)`,
      [id, profile, title, level],
    );
  }
  const row = async (id: string): Promise<R> =>
    (
      await pool.query<R>(
        'SELECT card_id, status, reminders_sent FROM candidate_visibility WHERE user_id = $1',
        [id],
      )
    ).rows[0] as R;
  const cardRows = async (): Promise<number> =>
    Number((await pool.query<R>('SELECT count(*) AS n FROM shared_candidate_cards')).rows[0]?.n);
  const company = async (name: string, normalized: string): Promise<string> =>
    String(
      (
        await pool.query<R>(
          `INSERT INTO companies (name, normalized_name) VALUES ($1, $2) RETURNING id`,
          [name, normalized],
        )
      ).rows[0]?.id,
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    pool = tdb.pool;
    app = await loginDatabase(tdb, 'app');
    worker = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-975 AC 2: opting in sets 60 days, writes a card, and an audit row without values', async () => {
    const id = await person();
    await withProfile(id);
    const acme = await company('Acme Co', 'acme co');
    const now = new Date('2027-01-10T10:00:00Z');
    const res = await withUserTx(app, id, (tx) =>
      optIn(tx, id, { chosen: FACTS, blocks: [{ companyId: acme, source: 'current_job' }], now }),
    );
    expect(res.expiresAt.getTime() - now.getTime()).toBe(60 * DAY);
    expect((await row(id)).status).toBe('active');
    expect((await row(id)).card_id).not.toBeNull();
    const audit = await pool.query<R>(
      `SELECT reason FROM audit_events WHERE user_id = $1 AND action = 'visibility.opt_in'`,
      [id],
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]?.reason).toBe('{"facts":["region"],"blocked":1}');
    expect(audit.rows[0]?.reason).not.toContain(acme);
  });

  it('T-975 AC 2: a renewal and a new opt-in each give a new card id, and withdrawing removes the card at once', async () => {
    const id = await person();
    await withProfile(id);
    const now = new Date('2027-01-10T10:00:00Z');
    await withUserTx(app, id, (tx) => optIn(tx, id, { chosen: FACTS, blocks: [], now }));
    const first = (await row(id)).card_id;
    const renewed = await withUserTx(app, id, (tx) =>
      renewVisibility(tx, id, new Date(now.getTime() + 50 * DAY)),
    );
    expect(renewed).not.toBeNull();
    const second = (await row(id)).card_id;
    expect(second).not.toBe(first);
    expect(
      await pool.query('SELECT 1 FROM shared_candidate_cards WHERE card_id = $1', [first]),
    ).toMatchObject({ rowCount: 0 });
    expect(await withUserTx(app, id, (tx) => withdrawVisibility(tx, id))).toBe(true);
    expect((await row(id)).status).toBe('withdrawn');
    expect((await row(id)).card_id).toBeNull();
    expect(
      await pool.query('SELECT 1 FROM shared_candidate_cards WHERE card_id = $1', [second]),
    ).toMatchObject({ rowCount: 0 });
    // Stopping twice, or renewing after a stop, does nothing.
    expect(await withUserTx(app, id, (tx) => withdrawVisibility(tx, id))).toBe(false);
    expect(await withUserTx(app, id, (tx) => renewVisibility(tx, id, now))).toBeNull();
    const again = await withUserTx(app, id, (tx) =>
      optIn(tx, id, { chosen: FACTS, blocks: [], now }),
    );
    expect(again.outcome.status).not.toBe('inactive');
    expect((await row(id)).card_id).not.toBe(second);
  });

  it('T-975: changing facts rebuilds the card and keeps the expiry', async () => {
    const id = await person();
    await withProfile(id);
    const now = new Date('2027-01-10T10:00:00Z');
    const a = await withUserTx(app, id, (tx) => optIn(tx, id, { chosen: FACTS, blocks: [], now }));
    const out = await withUserTx(app, id, (tx) =>
      changeVisibility(tx, id, { chosen: { ...FACTS, region: false }, blocks: [], now }),
    );
    expect(out).not.toBeNull();
    const state = await withUserTx(app, id, (tx) => readVisibility(tx, id));
    expect(state.visibility?.expiresAt?.getTime()).toBe(a.expiresAt.getTime());
    expect(state.visibility?.chosenFacts.region).toBe(false);
    const stranger = await person();
    expect(
      await withUserTx(app, stranger, (tx) =>
        changeVisibility(tx, stranger, { chosen: FACTS, blocks: [] }),
      ),
    ).toBeNull();
  });

  it('T-975 AC 2: the sweep deletes expired cards, marks the row expired and reports the lag', async () => {
    const id = await person();
    await withProfile(id);
    await withUserTx(app, id, (tx) =>
      optIn(tx, id, { chosen: FACTS, blocks: [], now: new Date() }),
    );
    const before = await cardRows();
    await pool.query(
      `UPDATE candidate_visibility SET expires_at = now() - interval '30 seconds' WHERE user_id = $1`,
      [id],
    );
    await pool.query(
      `UPDATE shared_candidate_cards SET expires_at = now() - interval '30 seconds'
       WHERE card_id = (SELECT card_id FROM candidate_visibility WHERE user_id = $1)`,
      [id],
    );
    const report = await withSystemTx(
      worker,
      { scope: 'visibility_expire', reason: 'sweep', trace: testTraceOrigin() },
      (tx) => expireCards(tx),
    );
    expect(report.expired).toBe(1);
    expect(report.cardsRemoved).toBe(1);
    expect(report.lagSeconds).toBeGreaterThanOrEqual(30);
    expect(await cardRows()).toBe(before - 1);
    expect((await row(id)).status).toBe('expired');
    expect((await row(id)).card_id).toBeNull();
  });

  it('T-975 D5: the sweep that ends a visibility queues the one notice with it, and a second sweep queues none', async () => {
    const id = await person();
    await withProfile(id);
    await withUserTx(app, id, (tx) =>
      optIn(tx, id, { chosen: FACTS, blocks: [], now: new Date() }),
    );
    await pool.query(
      `UPDATE candidate_visibility SET expires_at = now() - interval '5 seconds' WHERE user_id = $1`,
      [id],
    );
    const sweep = () =>
      withSystemTx(
        worker,
        { scope: 'visibility_expire', reason: 'sweep', trace: testTraceOrigin() },
        (tx) => expireCards(tx),
      );
    const notices = async () =>
      (
        await pool.query<{
          topic: string;
          payload: { userId: string; step: number };
          status: string;
        }>(
          `SELECT topic, payload, status FROM outbox WHERE user_id = $1 AND topic = 'notify.visibility_ending'`,
          [id],
        )
      ).rows;
    expect((await sweep()).expired).toBeGreaterThanOrEqual(1);
    expect(await notices()).toEqual([
      {
        topic: 'notify.visibility_ending',
        payload: { userId: id, step: 3 },
        status: 'pending',
      },
    ]);
    expect((await row(id)).status).toBe('expired');
    expect((await sweep()).expired).toBe(0);
    expect(await notices()).toHaveLength(1);
  });

  it('T-975: the sweep and the reminder finder run only in the visibility_expire scope', async () => {
    for (const fn of ['expireCards', 'dueReminders'] as const) {
      const wrong = withSystemTx(
        worker,
        { scope: 'visibility_stats', reason: 'wrong scope', trace: testTraceOrigin() },
        async (tx) => (fn === 'expireCards' ? await expireCards(tx) : await dueReminders(tx)),
      );
      await expect(wrong).rejects.toThrow();
      await expect(withUserTx(app, randomUUID(), (tx) => expireCards(tx))).rejects.toThrow();
    }
  });

  it('T-975: reminders go out once at 7 days and once at 1 day', async () => {
    const a = await person();
    const b = await person();
    for (const id of [a, b]) {
      await withProfile(id);
      await withUserTx(app, id, (tx) =>
        optIn(tx, id, { chosen: FACTS, blocks: [], now: new Date() }),
      );
    }
    await pool.query(
      `UPDATE candidate_visibility SET expires_at = now() + interval '6 days' WHERE user_id = $1`,
      [a],
    );
    await pool.query(
      `UPDATE candidate_visibility SET expires_at = now() + interval '20 hours' WHERE user_id = $1`,
      [b],
    );
    const run = () =>
      withSystemTx(
        worker,
        { scope: 'visibility_expire', reason: 'reminders', trace: testTraceOrigin() },
        (tx) => dueReminders(tx),
      );
    const first = (await run()).filter((r) => r.userId === a || r.userId === b);
    expect(first).toEqual(
      expect.arrayContaining([
        { userId: a, step: 1 },
        { userId: b, step: 2 },
      ]),
    );
    expect((await run()).filter((r) => r.userId === a || r.userId === b)).toEqual([]);
    await pool.query(
      `UPDATE candidate_visibility SET expires_at = now() + interval '20 hours' WHERE user_id = $1`,
      [a],
    );
    expect((await run()).filter((r) => r.userId === a)).toEqual([{ userId: a, step: 2 }]);
    expect((await row(a)).reminders_sent).toBe(2);
  });

  it('T-975 AC 4: the block list is suggested from experience, exact on the normalised name, never silent', async () => {
    const id = await person();
    const acme = await company('Zed Inc.', 'zed');
    await pool.query(
      `INSERT INTO experience_items (user_id, employer, title, is_current) VALUES
         ($1, 'ZED, Inc.', 'Dev', true), ($1, 'Zed', 'Dev', false), ($1, 'TinyCo', 'Dev', false)`,
      [id],
    );
    const s = await withUserTx(app, id, (tx) => suggestBlocks(tx, id));
    expect(s.matches).toEqual([{ companyId: acme, name: 'Zed Inc.', source: 'current_job' }]);
    expect(s.unmatched).toEqual(['TinyCo']);
  });

  it('T-975 AC 4: same-name twins are all suggested, so a twin without a domain cannot hide the real one', async () => {
    const id = await person();
    const bare = await company('Qux', 'qux');
    const real = await company('Qux', 'qux');
    const s = await withUserTx(app, id, (tx) => suggestBlocks(tx, id));
    expect(s.matches).toEqual([]);
    await pool.query(
      `INSERT INTO experience_items (user_id, employer, title, is_current) VALUES ($1, 'Qux', 'Dev', false)`,
      [id],
    );
    const t = await withUserTx(app, id, (tx) => suggestBlocks(tx, id));
    expect(t.matches.map((m) => m.companyId).sort()).toEqual([bare, real].sort());
  });

  it('T-975: the preview is the caller’s own card only, and carries no id or user', async () => {
    const mine = await person();
    const other = await person();
    await withProfile(mine);
    await withProfile(other);
    await withUserTx(app, mine, (tx) =>
      optIn(tx, mine, { chosen: FACTS, blocks: [], now: new Date() }),
    );
    const card = await withUserTx(app, mine, (tx) => readMyCard(tx));
    expect(card).not.toBeNull();
    expect(Object.keys(card ?? {}).sort()).toEqual([
      'activeThisMonth',
      'levelBand',
      'regionCode',
      'relocationOk',
      'roleFamily',
      'shown',
      'skillKeys',
      'workModes',
    ]);
    expect(await withUserTx(app, other, (tx) => readMyCard(tx))).toBeNull();
    await withUserTx(app, mine, (tx) => withdrawVisibility(tx, mine));
    expect(await withUserTx(app, mine, (tx) => readMyCard(tx))).toBeNull();
  });

  it('T-975: another candidate cannot read or change this one’s visibility rows', async () => {
    const mine = await person();
    const other = await person();
    await withProfile(mine);
    await withUserTx(app, mine, (tx) =>
      optIn(tx, mine, { chosen: FACTS, blocks: [], now: new Date() }),
    );
    expect((await withUserTx(app, other, (tx) => readVisibility(tx, other))).visibility).toBeNull();
    expect(await withUserTx(app, other, (tx) => withdrawVisibility(tx, other))).toBe(false);
    expect((await row(mine)).status).toBe('active');
  });
});
