/**
 * T-741 part 1, real Postgres: the draft's writers (docs/design/T-741.md D6, D8, D10). One open note
 * for each person, the first read and the purge queued in the transaction that inserts, the worker's
 * write guarded by round and status (so it writes nothing after a delete or an answer), the answer
 * moves the note to round 2 exactly once, confirming takes the note out once, and the purge deletes
 * only a note past its 24 hours.
 */
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import {
  answerNote,
  deleteNote,
  failNoteRead,
  finishNoteRead,
  insertNote,
  loadCurrentNote,
  loadNote,
  purgeExpiredNote,
  skipQuestion,
  takeReadyNote,
} from './experience-notes.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';
import type { Encrypted } from './codecs/encrypted.js';

const trace = testTraceOrigin();
const enc = (s: string) => Buffer.from(s) as unknown as Encrypted<string>;

describe.skipIf(DATABASE_URL === undefined)('T-741 experience note writers', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let worker: DataAccessHandle;
  const a = randomUUID();
  const b = randomUUID();
  const n1 = randomUUID();

  const put = (user: string, id: string) =>
    app.withUserTx(user, (tx) =>
      insertNote(
        tx,
        { id, userId: user, label: 'club', encText: enc('words'), wrappedKey: Buffer.from('k') },
        trace,
      ),
    );
  const topics = async () =>
    (
      await tdb.pool.query<{ topic: string; key: string }>(
        "SELECT topic, idempotency_key AS key FROM outbox WHERE topic LIKE 'workflow.experience_note%' ORDER BY topic, idempotency_key",
      )
    ).rows;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [i, id] of [a, b].entries())
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos-${String(i)}-${id}`,
        `u${String(i)}-${id}@example.test`,
      ]);
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('inserts one open note for a person and queues its first read and its purge', async () => {
    expect(await put(a, n1)).toBe(true);
    expect(await put(a, randomUUID())).toBe(false);
    expect(await topics()).toEqual([
      { topic: 'workflow.experience_note_purge', key: `experience_note_purge:${n1}` },
      { topic: 'workflow.experience_note_read', key: `experience_note:${n1}:1` },
    ]);
    const note = await app.withUserTx(a, (tx) => loadCurrentNote(tx, a));
    expect(note).toMatchObject({ id: n1, status: 'reading', round: 1, label: 'club' });
    expect(await app.withUserTx(b, (tx) => loadNote(tx, n1))).toBeNull();
  });

  it('the worker writes only while the note is still in that round and reading', async () => {
    const sys = (fn: Parameters<typeof worker.withSystemTx>[1]) =>
      worker.withSystemTx({ scope: 'workflow_step', userId: a, reason: 'test', trace }, fn);
    const reading = {
      status: 'question',
      asked: 'result',
      encReading: enc('r'),
      promptVersion: 'p',
    } as const;
    expect(await sys((tx) => finishNoteRead(tx, n1, 2, reading))).toBe(false);
    expect(await sys((tx) => finishNoteRead(tx, n1, 1, reading))).toBe(true);
    expect(await sys((tx) => finishNoteRead(tx, n1, 1, reading))).toBe(false);
    expect(await sys((tx) => failNoteRead(tx, n1, 1, 'read_failed'))).toBe(false);
    const note = await app.withUserTx(a, (tx) => loadNote(tx, n1));
    expect(note).toMatchObject({ status: 'question', asked: 'result' });
  });

  it('an answer moves the note to round 2 once and queues one more read', async () => {
    expect(
      await app.withUserTx(a, (tx) => answerNote(tx, { id: n1, userId: a }, enc('more'), trace)),
    ).toBe(true);
    expect(
      await app.withUserTx(a, (tx) => answerNote(tx, { id: n1, userId: a }, enc('again'), trace)),
    ).toBe(false);
    const note = await app.withUserTx(a, (tx) => loadNote(tx, n1));
    expect(note).toMatchObject({ status: 'reading', round: 2, encReading: null });
    expect((await topics()).map((t) => t.key)).toContain(`experience_note:${n1}:2`);
    // A round 1 write from a slow worker now changes nothing.
    const late = await worker.withSystemTx(
      { scope: 'workflow_step', userId: a, reason: 'test', trace },
      (tx) =>
        finishNoteRead(tx, n1, 1, {
          status: 'ready',
          asked: null,
          encReading: enc('x'),
          promptVersion: 'p',
        }),
    );
    expect(late).toBe(false);
  });

  it('confirming takes a ready note out once; skipping a question makes it ready without a read', async () => {
    await app.withUserTx(a, async (tx) => {
      await deleteNote(tx, n1);
    });
    const n2 = randomUUID();
    await put(a, n2);
    await worker.withSystemTx({ scope: 'workflow_step', userId: a, reason: 'test', trace }, (tx) =>
      finishNoteRead(tx, n2, 1, {
        status: 'question',
        asked: 'did',
        encReading: enc('r'),
        promptVersion: 'p',
      }),
    );
    expect(await app.withUserTx(a, (tx) => takeReadyNote(tx, n2, 1))).toBe(false);
    expect(await app.withUserTx(a, (tx) => skipQuestion(tx, n2, true))).toBe(true);
    expect(await app.withUserTx(a, (tx) => skipQuestion(tx, n2, true))).toBe(false);
    expect(await app.withUserTx(a, (tx) => takeReadyNote(tx, n2, 1))).toBe(false);
    expect(await app.withUserTx(a, (tx) => takeReadyNote(tx, n2, 2))).toBe(true);
    expect(await app.withUserTx(a, (tx) => takeReadyNote(tx, n2, 2))).toBe(false);
    expect(await app.withUserTx(a, (tx) => loadCurrentNote(tx, a))).toBeNull();
    // "I'd rather not say" with no line read at all ends as nothing_found, with no model call.
    const n3 = randomUUID();
    await put(a, n3);
    await worker.withSystemTx({ scope: 'workflow_step', userId: a, reason: 'test', trace }, (tx) =>
      finishNoteRead(tx, n3, 1, {
        status: 'question',
        asked: 'did',
        encReading: enc('r'),
        promptVersion: 'p',
      }),
    );
    expect(await app.withUserTx(a, (tx) => skipQuestion(tx, n3, false))).toBe(true);
    const failed = await app.withUserTx(a, (tx) => loadCurrentNote(tx, a));
    expect([failed?.status, failed?.errorCode, failed?.round]).toEqual([
      'failed',
      'nothing_found',
      2,
    ]);
  });

  it('the purge deletes only a note past its 24 hours, and a person deletes only their own', async () => {
    const n3 = randomUUID();
    await put(b, n3);
    const purge = () =>
      worker.withSystemTx({ scope: 'workflow_step', userId: b, reason: 'test', trace }, (tx) =>
        purgeExpiredNote(tx, n3),
      );
    expect(await purge()).toBe(false);
    await tdb.pool.query(
      "UPDATE experience_notes SET created_at = now() - interval '25 hours' WHERE id = $1",
      [n3],
    );
    expect(await app.withUserTx(a, (tx) => deleteNote(tx, n3))).toBe(false);
    expect(await purge()).toBe(true);
    expect(await purge()).toBe(false);
  });
});
