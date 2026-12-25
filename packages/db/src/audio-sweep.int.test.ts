/**
 * Audio sweeper storage (T-602 section 3, AC 1): the scope sees audio files older than 23 h 30 min
 * whatever their scan status, never younger ones or other purposes, and unlinks a session before
 * the file row goes.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { finishAudioSweep, listDueAudio } from './audio-sweep.js';
import { type DataAccess } from './index.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('T-602 audio sweep storage', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const sweep = { scope: 'audio_sweep' as const, reason: 'test', trace: testTraceOrigin() };

  const file = async (purpose: string, age: string, scan: string | null) =>
    (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO files (user_id, purpose, object_key, sha256, scan_status, created_at)
         VALUES ($1, $2, $3, 'x', $4, now() - $5::interval) RETURNING id`,
        [user, purpose, `users/${user}/${purpose}/${randomUUID()}`, scan, age],
      )
    ).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      'wos_s',
      's@example.test',
    ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('lists only audio older than 23 h 30 min, whatever the scan status', async () => {
    const young = await file('audio', '23 hours 29 minutes', 'clean');
    const oldClean = await file('audio', '23 hours 31 minutes', 'clean');
    const oldPending = await file('audio', '30 hours', 'pending');
    const oldQuarantined = await file('audio', '40 hours', 'quarantined');
    const oldNoScan = await file('audio', '25 hours', null);
    const oldResume = await file('resume', '300 hours', 'clean');
    const due = await data.withSystemTx(sweep, (tx) => listDueAudio(tx, 100));
    const ids = due.map((d) => d.fileId);
    expect(ids).toEqual(expect.arrayContaining([oldClean, oldPending, oldQuarantined, oldNoScan]));
    expect(ids).not.toContain(young);
    expect(ids).not.toContain(oldResume);
  });

  it('unlinks the session, then deletes the row; a second finish is a no-op', async () => {
    const f = await file('audio', '26 hours', 'clean');
    const s = (
      await tdb.pool.query<{ id: string }>(
        `INSERT INTO practice_sessions (user_id, question_key, question_text, mode, status, audio_file_id)
         VALUES ($1, 'common:x', 'Q?', 'voice', 'transcribing', $2) RETURNING id`,
        [user, f],
      )
    ).rows[0]?.id;
    expect(await data.withSystemTx(sweep, (tx) => finishAudioSweep(tx, f))).toBe(true);
    const row = await tdb.pool.query<{
      audio_file_id: string | null;
      audio_deleted_at: Date | null;
    }>('SELECT audio_file_id, audio_deleted_at FROM practice_sessions WHERE id = $1', [s]);
    expect(row.rows[0]?.audio_file_id).toBeNull();
    expect(row.rows[0]?.audio_deleted_at).not.toBeNull();
    expect((await tdb.pool.query('SELECT 1 FROM files WHERE id = $1', [f])).rowCount).toBe(0);
    expect(await data.withSystemTx(sweep, (tx) => finishAudioSweep(tx, f))).toBe(false);
  });

  it('cannot delete a young or non-audio file', async () => {
    const young = await file('audio', '1 hour', 'clean');
    const resume = await file('resume', '300 hours', 'clean');
    expect(await data.withSystemTx(sweep, (tx) => finishAudioSweep(tx, young))).toBe(false);
    expect(await data.withSystemTx(sweep, (tx) => finishAudioSweep(tx, resume))).toBe(false);
    expect(
      (await tdb.pool.query('SELECT 1 FROM files WHERE id = ANY($1)', [[young, resume]])).rowCount,
    ).toBe(2);
  });

  it('the worker reaches nothing but the two functions: no direct rows, scope required', async () => {
    await tdb.pool.query(
      `INSERT INTO practice_sessions (user_id, question_key, question_text, mode, status, transcript)
       VALUES ($1, 'common:t', 'Q?', 'text', 'done', 'secret words')`,
      [user],
    );
    const direct = await data.withSystemTx(sweep, (tx) =>
      tx.execute(
        sql`SELECT (SELECT count(*) FROM practice_sessions)::int AS s, (SELECT count(*) FROM files)::int AS f`,
      ),
    );
    expect(direct.rows[0]).toMatchObject({ s: 0, f: 0 });
    // Another scope, or no scope, may not call the functions.
    await expect(
      data.withSystemTx({ scope: 'retention_purge', reason: 't', trace: testTraceOrigin() }, (tx) =>
        listDueAudio(tx, 10),
      ),
    ).rejects.toThrow();
    await expect(
      data.withSystemTx({ scope: 'retention_purge', reason: 't', trace: testTraceOrigin() }, (tx) =>
        finishAudioSweep(tx, randomUUID()),
      ),
    ).rejects.toThrow();
  });

  it('the app role cannot execute the functions', async () => {
    await asRole(tdb.pool, 'autopilot_app', user, async (c) => {
      await expect(c.query('SELECT * FROM app_audio_sweep_due(10)')).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('a forged scope or gate set by a caller opens nothing, and the gate is closed after a call', async () => {
    const other = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      other,
      'wos_other',
      'other@example.test',
    ]);
    const old = await file('audio', '30 hours', 'clean');
    await asRole(tdb.pool, 'autopilot_app', other, async (c) => {
      await c.query("SELECT set_config('app.system_scope', 'audio_sweep', true)");
      await c.query("SELECT set_config('app.audio_sweep', 'on', true)");
      expect((await c.query('SELECT 1 FROM files WHERE id = $1', [old])).rowCount).toBe(0);
      expect((await c.query('DELETE FROM files WHERE id = $1', [old])).rowCount).toBe(0);
      await expect(c.query('SELECT * FROM app_audio_sweep_due(10)')).rejects.toThrow(
        /permission denied/,
      );
    });
    const gate = await data.withSystemTx(sweep, async (tx) => {
      await listDueAudio(tx, 10);
      return tx.execute(sql`SELECT coalesce(current_setting('app.audio_sweep', true), '') AS g`);
    });
    expect(gate.rows[0]).toMatchObject({ g: '' });
    expect((await tdb.pool.query('SELECT 1 FROM files WHERE id = $1', [old])).rowCount).toBe(1);
  });
});
