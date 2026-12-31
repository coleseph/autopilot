/**
 * T-998, real Postgres: the current-employer answers are the person's own rows under RLS, an employer with
 * no company record, "I have left" and "no employer now" are each stored and read back, another user
 * cannot read them, they leave with the account, and the verdict the send gate reads follows them (an
 * unanswered question is never a no; a company crawled later is matched by its name).
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { normalizeCompanyName } from '@autopilot/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import { loadEmployerAnswers, loadEmployerVerdict } from './employer-facts.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

/** The Postgres error code under drizzle's wrapper. */
const pgCode = (e: unknown): string | undefined => (e as { cause?: { code?: string } }).cause?.code;

describe.skipIf(DATABASE_URL === undefined)('T-998 current employer answers', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let worker: DataAccessHandle;
  const a = randomUUID();
  const b = randomUUID();
  const job = (names: string[], ids: string[] = []) => ({ companyIds: ids, companyNames: names });

  const answer = (u: string, kind: 'employer' | 'none', ans: string | null, name?: string) =>
    app.withUserTx(u, (tx) =>
      tx.execute(sql`
        INSERT INTO employer_answers (user_id, kind, answer, employer_name, name_key)
        VALUES (${u}, ${kind}, ${ans}, ${name ?? null}, ${name === undefined ? null : normalizeCompanyName(name)})`),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [i, id] of [a, b].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos-${String(i)}-${id}`,
        `u${String(i)}-${id}@example.test`,
      ]);
    }
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('T-998 AC 4: nothing stored reads as unanswered, never as no', async () => {
    expect(await app.withUserTx(a, (tx) => loadEmployerAnswers(tx, a))).toEqual([]);
    expect(await app.withUserTx(a, (tx) => loadEmployerVerdict(tx, a, job(['Acme'])))).toBe(
      'unanswered',
    );
  });

  it('T-998 AC 8: an employer with no company record, "left" and "no employer now" are stored and read back', async () => {
    await answer(a, 'employer', 'never', 'Acme, Inc.');
    await answer(a, 'employer', 'left', 'Old Job LLC');
    await answer(a, 'none', null);
    const rows = await app.withUserTx(a, (tx) => loadEmployerAnswers(tx, a));
    expect(rows).toHaveLength(3);
    expect(rows).toContainEqual({
      kind: 'employer',
      answer: 'never',
      nameKey: 'acme',
      companyId: null,
    });
    expect(rows).toContainEqual({
      kind: 'employer',
      answer: 'left',
      nameKey: 'old job',
      companyId: null,
    });
    expect(rows).toContainEqual({ kind: 'none', answer: null, nameKey: null, companyId: null });
    // One state for "no employer now", and one row per employer named.
    await expect(answer(a, 'none', null)).rejects.toSatisfy((e) => pgCode(e) === '23505');
    await expect(answer(a, 'employer', 'usual', 'ACME')).rejects.toSatisfy(
      (e) => pgCode(e) === '23505',
    );
    // A row that does not fit its kind is refused.
    await expect(answer(a, 'employer', null, 'No Answer Co')).rejects.toSatisfy(
      (e) => pgCode(e) === '23514',
    );
  });

  it('T-998 AC 8: another user cannot read them, and the worker sees only the user it acts for', async () => {
    expect(await app.withUserTx(b, (tx) => loadEmployerAnswers(tx, a))).toEqual([]);
    expect(await worker.withUserTx(b, (tx) => loadEmployerAnswers(tx, a))).toEqual([]);
    expect(await worker.withUserTx(a, (tx) => loadEmployerAnswers(tx, a))).toHaveLength(3);
    await expect(answer(b, 'employer', 'never', 'Acme')).resolves.toBeDefined();
    expect(await app.withUserTx(a, (tx) => loadEmployerAnswers(tx, a))).toHaveLength(3);
  });

  it('T-998 AC 3: an employer unknown today is blocked when it is crawled later, and a partial match holds and asks', async () => {
    // The company record appears later; the stored name finds it with no company id.
    const crawled = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name) VALUES ('ACME Incorporated') RETURNING id",
    );
    const id = crawled.rows[0]?.id ?? '';
    const verdict = (names: string[], ids: string[] = []) =>
      app.withUserTx(a, (tx) => loadEmployerVerdict(tx, a, job(names, ids)));
    expect(await verdict(['ACME Incorporated'], [id])).toBe('never');
    expect(await verdict(['Acme Cloud'])).toBe('uncertain');
    expect(await verdict(['Globex'])).toBe('clear');
    // A job that names no company cannot be told apart from the excluded one.
    expect(await verdict([])).toBe('uncertain');
    // "Left" and "usual" never exclude.
    expect(await verdict(['Old Job'])).toBe('clear');
  });

  it('with two employers named never, neither gets an automatic application', async () => {
    await answer(a, 'employer', 'never', 'Second Employer Co');
    const verdict = (n: string) => app.withUserTx(a, (tx) => loadEmployerVerdict(tx, a, job([n])));
    expect(await verdict('Acme')).toBe('never');
    expect(await verdict('Second Employer')).toBe('never');
  });

  it('T-998 AC 8: the answers leave with the account', async () => {
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [b]);
    const left = await tdb.pool.query('SELECT 1 FROM employer_answers WHERE user_id = $1', [b]);
    expect(left.rowCount).toBe(0);
  });
});
