/**
 * T-404 schema guarantees (docs/design/T-404.md section 5): AC 2 in the database (a ready composed
 * answer cites at least one fact), closed decision and status values, one row per field, at most
 * one of reference and value, RLS isolation, and cascade from the application.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {} from './client.js';
import {
  ApplicationNotOwnedError,
  loadReadyAnswers,
  saveApplicationAnswer,
} from './application-answers.js';
import { withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

async function state(pool: TestDatabase['pool'], text: string, values: unknown[] = []) {
  try {
    await pool.query(text, values);
    return 'ok';
  } catch (err) {
    return (err as { code?: string }).code ?? 'unknown';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-404 application_answers', () => {
  let tdb: TestDatabase;
  const a = randomUUID();
  const b = randomUUID();
  let appId = '';
  let n = 0;

  const newApp = async (): Promise<string> =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, 'matched', 'one_tap', 'greenhouse') RETURNING id",
        [a],
      )
    ).rows[0]?.id as string;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, name] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${name}`,
        `${name}@example.test`,
      ]);
    }
    appId = await newApp();
  });
  afterAll(async () => {
    await tdb.drop();
  });

  const insert = (cols: string, vals: unknown[]) => {
    n += 1;
    const ph = vals.map((_, i) => `$${String(i + 4)}`).join(', ');
    return state(
      tdb.pool,
      `INSERT INTO application_answers (user_id, application_id, field_signature, ${cols}) VALUES ($1, $2, $3, ${ph})`,
      [a, appId, `sig${String(n)}`, ...vals],
    );
  };

  it('a ready composed answer must cite at least one fact (AC 2)', async () => {
    const f = randomUUID();
    expect(await insert('decision, status, value', ['compose_text', 'ready', 'text'])).toBe(
      '23514',
    );
    expect(
      await insert('decision, status, value, fact_ids', ['compose_text', 'ready', 'text', []]),
    ).toBe('23514');
    expect(
      await insert('decision, status, value, fact_ids', ['compose_text', 'ready', 'text', [f]]),
    ).toBe('ok');
    // Pending and needs-you rows need no facts.
    expect(await insert('decision, status', ['compose_text', 'pending'])).toBe('ok');
    expect(await insert('decision, status', ['needs_you', 'needs_you'])).toBe('ok');
  });

  it('accepts only the closed decision and status values', async () => {
    expect(await insert('decision', ['guess'])).toBe('23514');
    expect(await insert('decision, status', ['stored', 'done'])).toBe('23514');
    expect(await insert('decision, status', ['stored', 'ready'])).toBe('ok');
  });

  it('holds a reference or a value, never both', async () => {
    expect(await insert('decision, answer_ref, value', ['stored', 'answers:1', 'secret'])).toBe(
      '23514',
    );
  });

  it('one row per field of an application', async () => {
    const q = (sig: string) =>
      state(
        tdb.pool,
        "INSERT INTO application_answers (user_id, application_id, field_signature, decision) VALUES ($1, $2, $3, 'needs_you')",
        [a, appId, sig],
      );
    expect(await q('dup')).toBe('ok');
    expect(await q('dup')).toBe('23505');
  });

  it('user B cannot read user A’s answers; the analytics role cannot read text', async () => {
    const count = (user: string) =>
      asRole(tdb.pool, 'autopilot_app', user, async (c) => {
        const r = await c.query('SELECT count(*)::int AS n FROM application_answers');
        return (r.rows[0] as { n: number }).n;
      });
    expect(await count(b)).toBe(0);
    expect(await count(a)).toBeGreaterThan(0);
    const grants = await tdb.pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.column_privileges WHERE table_name = 'application_answers' AND grantee = 'autopilot_analytics'",
    );
    const cols = grants.rows.map((r) => r.column_name);
    expect(cols).not.toContain('value');
    expect(cols).not.toContain('validator_report');
  });

  it('rows go with the application', async () => {
    const app2 = await newApp();
    await tdb.pool.query(
      "INSERT INTO application_answers (user_id, application_id, field_signature, decision) VALUES ($1, $2, 'x', 'needs_you')",
      [a, app2],
    );
    await tdb.pool.query('DELETE FROM applications WHERE id = $1', [app2]);
    const r = await tdb.pool.query('SELECT 1 FROM application_answers WHERE application_id = $1', [
      app2,
    ]);
    expect(r.rowCount).toBe(0);
  });

  it('repository: save replaces the earlier decision and only ready rows load', async () => {
    const db = await loginDatabase(tdb, 'app');
    const app = await newApp();
    const f = randomUUID();
    const base = {
      userId: a,
      applicationId: app,
      fieldSignature: 'why',
      intentKey: 'why_this_role',
      answerRef: null,
      validatorReport: { issues: [] },
      promptVersion: 'v1',
    } as const;
    await withUserTx(db, a, async (tx) => {
      await saveApplicationAnswer(tx, {
        trace: testTraceOrigin(),
        ...base,
        decision: 'compose_text',
        status: 'pending',
        value: null,
        factIds: [],
      });
      expect(await loadReadyAnswers(tx, app)).toEqual([]);
      await saveApplicationAnswer(tx, {
        trace: testTraceOrigin(),
        ...base,
        decision: 'compose_text',
        status: 'ready',
        value: 'I cut latency.',
        factIds: [f],
      });
      expect(await loadReadyAnswers(tx, app)).toEqual([
        {
          fieldSignature: 'why',
          intentKey: 'why_this_role',
          decision: 'compose_text',
          source: null,
          answerRef: null,
          value: 'I cut latency.',
          factIds: [f],
        },
      ]);
    });
  });

  it('repository: another user’s application is refused and nothing is written', async () => {
    const db = await loginDatabase(tdb, 'app');
    const f = randomUUID();
    const row = {
      trace: testTraceOrigin(),
      applicationId: appId,
      fieldSignature: 'cross',
      intentKey: null,
      decision: 'needs_you',
      status: 'needs_you',
      answerRef: null,
      value: null,
      factIds: [f],
      validatorReport: {},
      promptVersion: null,
    } as const;
    // B names A's application, whether as B or as A's id with B's session.
    await expect(
      withUserTx(db, b, (tx) => saveApplicationAnswer(tx, { ...row, userId: b })),
    ).rejects.toThrow(ApplicationNotOwnedError);
    await expect(
      withUserTx(db, b, (tx) => saveApplicationAnswer(tx, { ...row, userId: a })),
    ).rejects.toThrow();
    const n = await tdb.pool.query(
      "SELECT 1 FROM application_answers WHERE field_signature = 'cross'",
    );
    expect(n.rowCount).toBe(0);
    await withUserTx(db, a, (tx) => saveApplicationAnswer(tx, { ...row, userId: a }));
  });
});
