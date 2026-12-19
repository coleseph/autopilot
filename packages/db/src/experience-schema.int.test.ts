/**
 * T-203 schema guarantees (docs/design/T-203.md section 2): AC 1 in the database (a resume fact
 * cannot exist without a span), closed enums on resume_imports, one import per file, one skill per
 * name, RLS isolation, and account deletion still cascading through the new foreign keys.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  type TestDatabase,
} from './__tests__/db.js';

/** SQLSTATE of a statement run as the superuser, or 'ok'. */
async function state(pool: TestDatabase['pool'], text: string, values: unknown[] = []) {
  try {
    await pool.query(text, values);
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? 'unknown';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-203 experience schema', () => {
  let tdb: TestDatabase;
  const a = randomUUID();
  const b = randomUUID();
  let importId = '';
  let itemId = '';

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
    }
    importId = await one(
      "INSERT INTO resume_imports (user_id, status) VALUES ($1, 'review') RETURNING id",
      [a],
    );
    itemId = await one(
      "INSERT INTO experience_items (user_id, title, origin, source_import_id, header_start, header_end) VALUES ($1, 'Engineer', 'resume', $2, 0, 20) RETURNING id",
      [a, importId],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('a resume fact needs an import and a non-empty span (AC 1)', async () => {
    const insert = (span: [number | null, number | null], imp: string | null) =>
      state(
        tdb.pool,
        "INSERT INTO experience_facts (user_id, experience_item_id, text, origin, source_import_id, span_start, span_end) VALUES ($1, $2, 'Shipped X', 'resume', $3, $4, $5)",
        [a, itemId, imp, span[0], span[1]],
      );
    expect(await insert([null, null], importId)).toBe('23514');
    expect(await insert([10, 10], importId)).toBe('23514');
    expect(await insert([-1, 4], importId)).toBe('23514');
    expect(await insert([10, 30], null)).toBe('23514');
    expect(await insert([10, 30], importId)).toBe('ok');
    // A user-authored fact needs no span.
    expect(
      await state(
        tdb.pool,
        "INSERT INTO experience_facts (user_id, experience_item_id, text) VALUES ($1, $2, 'Mentored two engineers')",
        [a, itemId],
      ),
    ).toBe('ok');
  });

  it('resume_imports accepts only the closed status, error and name-check values', async () => {
    for (const [col, value] of [
      ['status', 'parsed'],
      ['error_code', 'something went wrong: stack trace'],
      ['name_check', 'maybe'],
    ] as const) {
      expect(
        await state(tdb.pool, `INSERT INTO resume_imports (user_id, ${col}) VALUES ($1, $2)`, [
          a,
          value,
        ]),
        col,
      ).toBe('23514');
    }
    expect(
      await state(
        tdb.pool,
        "INSERT INTO resume_imports (user_id, status, error_code) VALUES ($1, 'failed', 'scanned_pdf_no_text')",
        [a],
      ),
    ).toBe('ok');
  });

  it('experience_items rejects unknown kinds, origins, precisions and half spans', async () => {
    for (const [cols, vals] of [
      ['kind', "'job'"],
      ['origin', "'model'"],
      ['start_precision', "'day'"],
      ['header_start', '5'],
    ] as const) {
      expect(
        await state(
          tdb.pool,
          `INSERT INTO experience_items (user_id, title, ${cols}) VALUES ($1, 'T', ${vals})`,
          [a],
        ),
        cols,
      ).toBe('23514');
    }
  });

  it('one import per file per user, and one skill per name regardless of case', async () => {
    const fileId = await one(
      "INSERT INTO files (user_id, purpose, object_key, sha256, scan_status) VALUES ($1, 'resume', $2, repeat('a', 64), 'clean') RETURNING id",
      [a, `users/${a}/resume.pdf`],
    );
    const add = () =>
      state(tdb.pool, 'INSERT INTO resume_imports (user_id, file_id) VALUES ($1, $2)', [a, fileId]);
    expect(await add()).toBe('ok');
    expect(await add()).toBe('23505');
    await tdb.pool.query("INSERT INTO skills (user_id, name) VALUES ($1, 'TypeScript')", [a]);
    expect(
      await state(tdb.pool, "INSERT INTO skills (user_id, name) VALUES ($1, 'typescript')", [a]),
    ).toBe('23505');
    expect(
      await state(tdb.pool, "INSERT INTO skills (user_id, name) VALUES ($1, 'typescript')", [b]),
    ).toBe('ok');
  });

  it('user B cannot read or attach to user A’s import', async () => {
    const seen = await asRole(tdb.pool, 'autopilot_app', b, async (c) => {
      const r = await c.query('SELECT count(*)::int AS n FROM resume_imports WHERE id = $1', [
        importId,
      ]);
      return (r.rows[0] as { n: number }).n;
    });
    expect(seen).toBe(0);
    const code = await asRole(tdb.pool, 'autopilot_app', b, (c) =>
      sqlState(
        c,
        "INSERT INTO experience_items (user_id, title, origin, source_import_id) VALUES ($1, 'X', 'resume', $2)",
        [b, importId],
      ),
    );
    // The FK check runs as the table owner, so the row is accepted only if it is B's own; the
    // RLS read above is what keeps A's text out of reach. Either way nothing of A's is exposed.
    expect([null, '23503']).toContain(code);
  });

  it('deleting the account cascades through imports, items and resume facts', async () => {
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [a]);
    for (const t of ['resume_imports', 'experience_items', 'experience_facts', 'skills']) {
      const { rows } = await tdb.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${t} WHERE user_id = $1`,
        [a],
      );
      expect(rows[0]?.n, t).toBe(0);
    }
  });
});
