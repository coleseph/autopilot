/**
 * T-863 AC 4 and AC 5 on real Postgres: visitors without an account leave after 24 idle hours with
 * their files, and a restored database has none of them before it serves traffic.
 */
import { randomUUID } from 'node:crypto';
import { GuestKey, newGuestKeyBytes } from '@autopilot/crypto';
import {
  createWrappedKeyStore,
  insertGuestStart,
  touchGuestStart,
  type DataAccessHandle,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it as vitestIt } from 'vitest';
import { runGuestSweep } from './guest-sweep.js';
import { reapplyCompletedDeletions } from './reapply.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('T-863 visitors leave', () => {
  let tdb: TestDatabase;
  let api: DataAccessHandle;
  let data: DataAccessHandle;
  /** `guests/<id>/…`, as the buckets hold them. */
  const files = new Set<string>();
  let broken = '';
  const store = {
    erase: (id: string) => {
      if (id === broken) return Promise.reject(new Error('S3 is down for this one'));
      return Promise.resolve(Number(files.delete(id)));
    },
    eraseAll: () => {
      const n = files.size;
      files.clear();
      return Promise.resolve(n);
    },
  };
  const q = async <T extends Record<string, unknown>>(text: string, params: unknown[] = []) =>
    (await tdb.pool.query<T>(text, params)).rows;
  const left = async () =>
    (await q<{ id: string }>('SELECT id FROM guest_starts')).map((r) => r.id);

  async function visitor(idle: string, withFile = false): Promise<string> {
    const id = randomUUID();
    const ref = { userId: id, table: 'guest_starts', column: 'enc_state', rowId: id };
    const encState = new GuestKey(id, newGuestKeyBytes()).encrypt(ref, '{"facts":{}}');
    await api.withGuestTx(id, (tx) => insertGuestStart(tx, { id, encState, noticeVersion: 1 }));
    await q(
      `UPDATE guest_starts SET last_seen_at = now() - $2::interval,
              resume_notice_version = 1, file_id = $3 WHERE id = $1`,
      [id, idle, withFile ? randomUUID() : null],
    );
    if (withFile) files.add(id);
    return id;
  }

  beforeAll(async () => {
    tdb = await createTestDatabase();
    api = await loginDataAccess(tdb, 'app', { max: 2 });
    data = await loginDataAccess(tdb, 'privacy', { max: 2 });
  });
  afterAll(async () => {
    await api.close();
    await data.close();
    await tdb.drop();
  });
  beforeEach(async () => {
    files.clear();
    broken = '';
    await q('TRUNCATE guest_starts');
  });

  it('T-863 AC 4: row and file are gone after 24 idle hours; a visitor who acts stays', async () => {
    const stays = [await visitor('10 minutes', true), await visitor('23 hours 59 minutes', true)];
    const back = stays[1] ?? '';
    await api.withGuestTx(back, (tx) => touchGuestStart(tx, back));
    for (let i = 0; i < 5; i += 1) await visitor('24 hours 6 minutes', i % 2 === 0);
    expect(await runGuestSweep({ data, files: store, batchSize: 2 })).toEqual({
      deleted: 5,
      failed: 0,
    });
    expect((await left()).sort()).toEqual([...stays].sort());
    expect([...files].sort()).toEqual([...stays].sort());
    expect(await runGuestSweep({ data, files: store })).toEqual({ deleted: 0, failed: 0 });
  });

  it('T-863 AC 4: a file that cannot be deleted keeps its row for the next run, and the run fails', async () => {
    broken = await visitor('25 hours', true);
    const other = await visitor('25 hours', true);
    await expect(runGuestSweep({ data, files: store, batchSize: 1 })).rejects.toThrow('1 idle');
    expect(await left()).toEqual([broken]);
    expect(files.has(other)).toBe(false);
    broken = '';
    await runGuestSweep({ data, files: store });
    expect(await left()).toEqual([]);
    expect(files.size).toBe(0);
  });

  it('T-863 AC 5: the restore command drops every visitor, active ones too, and a second run finds none', async () => {
    await visitor('1 minute', true);
    await visitor('30 hours');
    files.add('without-a-row');
    const keys = createWrappedKeyStore(data);
    const run = () =>
      reapplyCompletedDeletions({
        data,
        keyring: { shred: (id) => keys.destroy(id) },
        guestFiles: store,
      });
    expect((await run()).guests).toEqual({ rows: 2, files: 2 });
    expect(await left()).toEqual([]);
    expect((await run()).guests).toEqual({ rows: 0, files: 0 });
  });

  it('T-863 AC 9: the audit trail says how many left, and never who', async () => {
    const id = await visitor('25 hours');
    await runGuestSweep({ data, files: store });
    const rows = await q<{ line: string }>(
      'SELECT row_to_json(a)::text AS line FROM audit_events a',
    );
    expect(rows.some((r) => r.line.includes('guest_starts:1'))).toBe(true);
    expect(rows.filter((r) => r.line.includes(id))).toEqual([]);
  });
});
