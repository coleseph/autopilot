/**
 * T-741 part 1: the draft table (docs/design/T-741.md D1). One open draft for each person, closed
 * enums, a round that cannot pass 2, an error code exactly when the draft failed, RLS isolation for
 * the API and the worker, and the 24-hour retention policy for the purge.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asRole, createTestDatabase, DATABASE_URL, type TestDatabase } from './__tests__/db.js';

async function state(tdb: TestDatabase, text: string, values: unknown[]) {
  try {
    await tdb.pool.query(text, values);
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? 'unknown';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-741 experience_notes', () => {
  let tdb: TestDatabase;
  const a = randomUUID();
  const b = randomUUID();
  const insert = (user: string, extra = '', cols = '') =>
    state(
      tdb,
      `INSERT INTO experience_notes (user_id, label, enc_text, wrapped_key${cols}) VALUES ($1, 'club', '\\x01', '\\x02'${extra})`,
      [user],
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('keeps one open draft for each person', async () => {
    expect(await insert(a)).toBe('ok');
    expect(await insert(a)).toBe('23505');
    expect(await insert(b)).toBe('ok');
  });

  it('accepts only the closed labels, statuses, rounds, questions and error codes', async () => {
    await tdb.pool.query('DELETE FROM experience_notes');
    expect(await insert(a, ", 'x'", ', status')).toBe('23514');
    expect(await insert(a, ', 3', ', round')).toBe('23514');
    expect(await insert(a, ", 'why'", ', asked')).toBe('23514');
    expect(
      await state(
        tdb,
        "INSERT INTO experience_notes (user_id, label, enc_text, wrapped_key) VALUES ($1, 'job', '\\x01', '\\x02')",
        [a],
      ),
    ).toBe('23514');
    expect(await insert(a, ", 'question', 2, 'did'", ', status, round, asked')).toBe('ok');
  });

  it('has an error code exactly when the draft failed', async () => {
    await tdb.pool.query('DELETE FROM experience_notes');
    expect(await insert(a, ", 'failed'", ', status')).toBe('23514');
    expect(await insert(a, ", 'ready', 'read_failed'", ', status, error_code')).toBe('23514');
    expect(await insert(a, ", 'failed', 'a stack trace'", ', status, error_code')).toBe('23514');
    expect(await insert(a, ", 'failed', 'nothing_found'", ', status, error_code')).toBe('ok');
  });

  it('shows a person only their own draft, to the API and to the worker', async () => {
    await tdb.pool.query('DELETE FROM experience_notes');
    await insert(a);
    await insert(b);
    for (const role of ['autopilot_app', 'autopilot_worker'] as const) {
      const seen = await asRole(tdb.pool, role, a, async (c) => {
        const r = await c.query<{ user_id: string }>('SELECT user_id FROM experience_notes');
        return r.rows.map((x) => x.user_id);
      });
      expect(seen, role).toEqual([a]);
    }
    const none = await asRole(tdb.pool, 'autopilot_app', null, async (c) => {
      const r = await c.query('SELECT 1 FROM experience_notes');
      return r.rowCount;
    });
    expect(none).toBe(0);
  });

  it('lets the purge see and delete only drafts older than 24 hours', async () => {
    await tdb.pool.query('DELETE FROM experience_notes');
    await insert(a, ", now() - interval '25 hours'", ', created_at');
    await insert(b);
    const purged = await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'retention_purge', true)");
      const r = await c.query('DELETE FROM experience_notes RETURNING user_id');
      return r.rows.map((x: { user_id: string }) => x.user_id);
    });
    expect(purged).toEqual([a]);
  });

  it('goes with the account', async () => {
    await tdb.pool.query('DELETE FROM experience_notes');
    await insert(a);
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [a]);
    const left = await tdb.pool.query('SELECT 1 FROM experience_notes WHERE user_id = $1', [a]);
    expect(left.rowCount).toBe(0);
  });
});
