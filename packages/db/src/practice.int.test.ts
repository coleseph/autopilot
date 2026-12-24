/**
 * T-602 part 2a storage: RLS isolation, the one-answer rule, the per-user score cache (never
 * matching another user's session), failure states, the schedule upsert and due list, and the
 * system_checks grants (design sections 5, 7 and 11).
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  acceptPracticeAnswer,
  answersSince,
  completePracticeSession,
  createPracticeSession,
  deletePracticeSession,
  failPracticeSession,
  findCachedJudgement,
  getPracticeSession,
  getScheduleBox,
  listDueSchedule,
  upsertSchedule,
} from './practice.js';
import { withUserTx } from './tx.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

const Q = 'pack:abc-123';

describe.skipIf(DATABASE_URL === undefined)('T-602 practice storage', () => {
  let tdb: TestDatabase;
  const a = randomUUID();
  const b = randomUUID();
  let appDb: Database;
  const db = () => appDb;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    appDb = await loginDatabase(tdb, 'app');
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

  const start = (user: string, mode: 'text' | 'voice' = 'text') =>
    withUserTx(db(), user, (tx) =>
      createPracticeSession(tx, user, {
        questionKey: Q,
        questionText: 'Tell me about a time.',
        mode,
      }),
    );

  it('isolates sessions per user (RLS)', async () => {
    const id = await start(a);
    expect(await withUserTx(db(), a, (tx) => getPracticeSession(tx, id))).toMatchObject({
      status: 'awaiting_answer',
      mode: 'text',
    });
    expect(await withUserTx(db(), b, (tx) => getPracticeSession(tx, id))).toBeNull();
    expect(await withUserTx(db(), b, (tx) => deletePracticeSession(tx, id))).toBe(false);
  });

  it('accepts one answer only, and only of the session mode', async () => {
    const id = await start(a);
    const voice = await withUserTx(db(), a, (tx) =>
      acceptPracticeAnswer(tx, id, { kind: 'voice', fileId: randomUUID(), durationMs: 1000 }),
    );
    expect(voice).toBe('wrong_mode');
    const first = await withUserTx(db(), a, (tx) =>
      acceptPracticeAnswer(tx, id, { kind: 'text', text: 'I fixed it.' }),
    );
    const second = await withUserTx(db(), a, (tx) =>
      acceptPracticeAnswer(tx, id, { kind: 'text', text: 'Again.' }),
    );
    expect([first, second]).toEqual(['accepted', 'already_answered']);
    expect((await withUserTx(db(), a, (tx) => getPracticeSession(tx, id)))?.status).toBe('scoring');
    expect(
      await withUserTx(db(), b, (tx) => acceptPracticeAnswer(tx, id, { kind: 'text', text: 'x' })),
    ).toBe('not_found');
  });

  const file = async (user: string, purpose: string) =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO files (user_id, purpose, object_key, sha256, scan_status)
         VALUES ($1, $2, $3, 'x', 'clean') RETURNING id`,
        [user, purpose, `k/${randomUUID()}`],
      )
    ).rows[0]?.id ?? '';

  it('a voice answer accepts only the user’s own audio file', async () => {
    const id = await start(b, 'voice');
    const voice = (fileId: string) =>
      withUserTx(db(), b, (tx) =>
        acceptPracticeAnswer(tx, id, { kind: 'voice', fileId, durationMs: 5000 }),
      );
    expect(await voice(await file(a, 'audio'))).toBe('not_found');
    expect(await voice(await file(b, 'resume'))).toBe('not_found');
    expect((await withUserTx(db(), b, (tx) => getPracticeSession(tx, id)))?.status).toBe(
      'awaiting_answer',
    );
    expect(await voice(await file(b, 'audio'))).toBe('accepted');
  });

  it('a session can only link the user’s own prep pack', async () => {
    const pack = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO prep_packs (user_id) VALUES ($1) RETURNING id`,
        [a],
      )
    ).rows[0]?.id;
    const make = (user: string) =>
      withUserTx(db(), user, (tx) =>
        createPracticeSession(tx, user, {
          questionKey: Q,
          questionText: 'Q?',
          mode: 'text',
          prepPackId: pack ?? null,
        }),
      );
    await expect(make(b)).rejects.toThrow(/not owned/);
    await expect(make(a)).resolves.toBeTruthy();
  });

  it('the schedule can only point at the user’s own session', async () => {
    const theirs = await start(a);
    await expect(
      withUserTx(db(), b, (tx) =>
        upsertSchedule(tx, b, {
          questionKey: Q,
          box: 1,
          dueAt: new Date(),
          lastScore: 1,
          sessionId: theirs,
        }),
      ),
    ).rejects.toThrow(/not owned/);
  });

  it('the score cache returns this user’s own judgement and never another user’s', async () => {
    const id = await start(a);
    const judgement = { relevance: 'on_topic' };
    await withUserTx(db(), a, (tx) =>
      completePracticeSession(tx, id, {
        transcript: 'the same words',
        metrics: { words: 3 },
        judgement,
        rubricScores: { overall: 70 },
        feedback: '[]',
        scoreKey: 'key-1',
        rubricVersion: 1,
        sttProvider: null,
      }),
    );
    const other = await start(a);
    expect(await withUserTx(db(), a, (tx) => findCachedJudgement(tx, 'key-1', 1, other))).toEqual(
      judgement,
    );
    expect(
      await withUserTx(db(), a, (tx) => findCachedJudgement(tx, 'key-1', 2, other)),
    ).toBeNull();
    expect(await withUserTx(db(), a, (tx) => findCachedJudgement(tx, 'key-1', 1, id))).toBeNull();
    // User b has the same transcript and key; a's judgement is invisible to b.
    const bid = await start(b);
    expect(await withUserTx(db(), b, (tx) => findCachedJudgement(tx, 'key-1', 1, bid))).toBeNull();
  });

  it('records a failure and the closed values are enforced in SQL', async () => {
    const id = await start(a);
    await withUserTx(db(), a, (tx) => failPracticeSession(tx, id, 'no_speech'));
    expect(await withUserTx(db(), a, (tx) => getPracticeSession(tx, id))).toMatchObject({
      status: 'failed',
      failure: 'no_speech',
    });
    const bad = (sqlText: string) =>
      asRole(tdb.pool, 'autopilot_app', a, async (c) => {
        await c.query('SAVEPOINT s');
        try {
          await c.query(sqlText, [id]);
          return 'ok';
        } catch (err) {
          return (err as { code?: string }).code ?? 'unknown';
        }
      });
    expect(await bad(`UPDATE practice_sessions SET status = 'weird' WHERE id = $1`)).toBe('23514');
    expect(await bad(`UPDATE practice_sessions SET failure = 'weird' WHERE id = $1`)).toBe('23514');
    expect(await bad(`UPDATE practice_sessions SET question_key = '../x' WHERE id = $1`)).toBe(
      '23514',
    );
    expect(await bad(`UPDATE practice_sessions SET duration_ms = 181000 WHERE id = $1`)).toBe(
      '23514',
    );
  });

  it('counts answers started in a window', async () => {
    const n = await withUserTx(db(), a, (tx) =>
      answersSince(tx, new Date(Date.now() - 86_400_000)),
    );
    expect(n).toBeGreaterThanOrEqual(3);
    expect(await withUserTx(db(), a, (tx) => answersSince(tx, new Date(Date.now() + 60_000)))).toBe(
      0,
    );
  });

  it('keeps one schedule row per question, per user, and lists what is due', async () => {
    const id = await start(a);
    const now = new Date('2026-12-19T12:00:00Z');
    await withUserTx(db(), a, async (tx) => {
      await upsertSchedule(tx, a, {
        questionKey: Q,
        box: 2,
        dueAt: new Date('2026-12-19T11:00:00Z'),
        lastScore: 85,
        sessionId: id,
      });
      await upsertSchedule(tx, a, {
        questionKey: Q,
        box: 3,
        dueAt: new Date('2026-12-30T11:00:00Z'),
        lastScore: 90,
        sessionId: id,
      });
      await upsertSchedule(tx, a, {
        questionKey: 'common:q1',
        box: 1,
        dueAt: new Date('2026-12-18T11:00:00Z'),
        lastScore: 40,
        sessionId: id,
      });
    });
    expect(await withUserTx(db(), a, (tx) => getScheduleBox(tx, Q))).toBe(3);
    const due = await withUserTx(db(), a, (tx) => listDueSchedule(tx, now));
    expect(due.map((d) => d.questionKey)).toEqual(['common:q1']);
    expect(await withUserTx(db(), b, (tx) => listDueSchedule(tx, now))).toEqual([]);
    expect(await withUserTx(db(), b, (tx) => getScheduleBox(tx, Q))).toBeNull();
    // Deleting the session keeps the schedule row (last_session_id is set null).
    await withUserTx(db(), a, (tx) => deletePracticeSession(tx, id));
    expect(await withUserTx(db(), a, (tx) => getScheduleBox(tx, Q))).toBe(3);
  });

  it('system_checks: the app reads, the worker writes, the app cannot write', async () => {
    const write = (role: 'autopilot_app' | 'autopilot_worker' | 'autopilot_analytics') =>
      asRole(tdb.pool, role, a, async (c) => {
        try {
          await c.query(
            `INSERT INTO system_checks (name, ok, checked_at) VALUES ('aws_ai_opt_out', true, now())
             ON CONFLICT (name) DO UPDATE SET ok = EXCLUDED.ok, checked_at = EXCLUDED.checked_at`,
          );
          return 'ok';
        } catch (err) {
          return (err as { code?: string }).code ?? 'unknown';
        }
      });
    expect(await write('autopilot_worker')).toBe('ok');
    expect(await write('autopilot_app')).toBe('42501');
    // asRole rolls back, so seed the row directly to prove the app can read what the worker writes.
    await tdb.pool.query(
      `INSERT INTO system_checks (name, ok, checked_at) VALUES ('aws_ai_opt_out', true, now())`,
    );
    const read = await asRole(tdb.pool, 'autopilot_app', a, async (c) => {
      const r = await c.query<{ name: string; ok: boolean }>(`SELECT name, ok FROM system_checks`);
      return r.rows;
    });
    expect(read).toEqual([{ name: 'aws_ai_opt_out', ok: true }]);
  });
});
