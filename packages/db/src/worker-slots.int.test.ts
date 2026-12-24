/**
 * T-702 executor slots on real Postgres: the lowest free slot, takeover only 10 seconds after a
 * lease ended, fenced renew and release, the orphan sweep, and who may call the functions at all.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import { withSystemTx } from './tx.js';
import {
  acquireWorkerSlot,
  claimOrphanSlot,
  finishOrphanSweep,
  releaseWorkerSlot,
  renewWorkerSlot,
  type SlotLease,
} from './worker-slots.js';
import {
  asRole,
  createTestDatabase,
  DATABASE_URL,
  sqlState,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

import { testTraceOrigin } from '@autopilot/contracts/testing';
describe.skipIf(DATABASE_URL === undefined)('worker slots (T-702)', () => {
  let tdb: TestDatabase;
  let db: Database;

  const tx = <T>(fn: Parameters<typeof withSystemTx<T>>[2]): Promise<T> =>
    withSystemTx(db, { scope: 'worker_slots', reason: 'test', trace: testTraceOrigin() }, fn);
  const acquire = (holder: string, maxSlots = 4, role = 'general') =>
    tx((t) => acquireWorkerSlot(t, { role, holder, maxSlots, leaseSeconds: 60 }));
  const need = (lease: SlotLease | undefined): SlotLease => {
    if (lease === undefined) throw new Error('expected a lease');
    return lease;
  };
  /** Moves a slot's clocks back, as if `lease` ended `ago` seconds ago and nothing touched it since. */
  const age = async (slot: number, ago: number, role = 'general'): Promise<void> => {
    await tdb.pool.query(
      `UPDATE worker_slots SET lease_until = now() - make_interval(secs => $1),
         last_seen_at = now() - make_interval(secs => $1) WHERE role = $2 AND slot = $3`,
      [ago, role, slot],
    );
  };
  const row = async (slot: number, role = 'general') =>
    (
      await tdb.pool.query<{ holder: string | null; swept_at: Date | null }>(
        'SELECT holder, swept_at FROM worker_slots WHERE role = $1 AND slot = $2',
        [role, slot],
      )
    ).rows[0];

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'worker');
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    await tdb.pool.query('DELETE FROM worker_slots');
  });

  it('hands out the lowest free slot and none when all are held', async () => {
    const a = need(await acquire('task-a', 2));
    const b = need(await acquire('task-b', 2));
    expect([a.slot, b.slot]).toEqual([0, 1]);
    expect(await acquire('task-c', 2)).toBeUndefined();
    // Roles do not share slots.
    expect(need(await acquire('task-p', 2, 'privacy')).slot).toBe(0);
  });

  it('gives each of five racing tasks its own slot, and the surplus nothing', async () => {
    const results = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((h) => acquire(`task-${h}`, 3)),
    );
    const won = results.flatMap((r) => (r === undefined ? [] : [r.slot]));
    expect(won.sort()).toEqual([0, 1, 2]);
    expect(results.filter((r) => r === undefined)).toHaveLength(2);
  });

  it('takes a slot over only 10 seconds after its lease ended, and fences the old holder', async () => {
    const old = need(await acquire('task-old', 1));
    await age(0, 9);
    expect(await acquire('task-new', 1)).toBeUndefined();
    await age(0, 11);
    // The lease ended 11 seconds ago: the holder can no longer renew it, and nobody has taken it yet.
    expect(await tx((t) => renewWorkerSlot(t, old, 60))).toBe(false);
    const fresh = need(await acquire('task-new', 1));
    expect(fresh.slot).toBe(0);
    expect(fresh.leaseId).not.toBe(old.leaseId);
    // The stale holder's late calls change nothing.
    expect(await tx((t) => renewWorkerSlot(t, old, 60))).toBe(false);
    expect(await tx((t) => releaseWorkerSlot(t, old))).toBe(false);
    expect((await row(0))?.holder).toBe('task-new');
  });

  it('renews a held lease, gives a slot back at once, and a new task reuses it', async () => {
    const a = need(await acquire('task-a', 1));
    expect(await tx((t) => renewWorkerSlot(t, a, 60))).toBe(true);
    expect(await tx((t) => releaseWorkerSlot(t, a))).toBe(true);
    expect(await tx((t) => releaseWorkerSlot(t, a))).toBe(false);
    expect(await tx((t) => renewWorkerSlot(t, a, 60))).toBe(false);
    expect(need(await acquire('task-b', 1)).slot).toBe(0);
  });

  describe('the orphan sweep', () => {
    it('never sweeps a held slot or one used within the last lease length', async () => {
      const a = need(await acquire('task-a', 2));
      const claim = (): Promise<SlotLease | undefined> =>
        tx((t) => claimOrphanSlot(t, { role: 'general', holder: 'sweeper', leaseSeconds: 60 }));
      expect(await claim()).toBeUndefined();
      await tx((t) => releaseWorkerSlot(t, a));
      expect(await claim()).toBeUndefined(); // released a moment ago
      await age(0, 30);
      expect(await claim()).toBeUndefined(); // quiet for 30 s of the 60
      await age(0, 120);
      expect(need(await claim()).slot).toBe(0);
    });

    it('sweeps an abandoned slot once, with a lease nobody else can take or sweep', async () => {
      need(await acquire('task-dead', 1));
      await age(0, 200); // the task died: its lease ended long ago
      const swept = need(
        await tx((t) =>
          claimOrphanSlot(t, { role: 'general', holder: 'sweeper-1', leaseSeconds: 60 }),
        ),
      );
      expect(swept.slot).toBe(0);
      // While the sweeper holds it, no task takes the slot and no second sweeper claims it.
      expect(await acquire('task-new', 1)).toBeUndefined();
      expect(
        await tx((t) =>
          claimOrphanSlot(t, { role: 'general', holder: 'sweeper-2', leaseSeconds: 60 }),
        ),
      ).toBeUndefined();
      expect(await tx((t) => finishOrphanSweep(t, swept))).toBe(true);
      expect((await row(0))?.swept_at).not.toBeNull();
      // Swept: not claimed again until the slot is used again.
      await age(0, 500);
      expect(
        await tx((t) =>
          claimOrphanSlot(t, { role: 'general', holder: 'sweeper-2', leaseSeconds: 60 }),
        ),
      ).toBeUndefined();
      const again = need(await acquire('task-new', 1));
      await tx((t) => releaseWorkerSlot(t, again));
      await age(0, 500);
      // The earlier sweep happened before all this, too.
      await tdb.pool.query(
        "UPDATE worker_slots SET swept_at = now() - interval '1000 seconds' WHERE slot = 0",
      );
      expect(
        need(
          await tx((t) =>
            claimOrphanSlot(t, { role: 'general', holder: 'sweeper-2', leaseSeconds: 60 }),
          ),
        ).slot,
      ).toBe(0);
    });

    it('lets a sweeper that died mid-sweep be replaced, and fences its late finish', async () => {
      need(await acquire('task-dead', 1));
      await age(0, 200);
      const first = need(
        await tx((t) =>
          claimOrphanSlot(t, { role: 'general', holder: 'sweeper-1', leaseSeconds: 60 }),
        ),
      );
      await age(0, 200); // the sweeper died too
      const second = need(
        await tx((t) =>
          claimOrphanSlot(t, { role: 'general', holder: 'sweeper-2', leaseSeconds: 60 }),
        ),
      );
      expect(second.leaseId).not.toBe(first.leaseId);
      expect(await tx((t) => finishOrphanSweep(t, first))).toBe(false);
      expect(await tx((t) => finishOrphanSweep(t, second))).toBe(true);
    });
  });

  describe('who may call it', () => {
    const call = 'SELECT * FROM app_worker_slot_acquire($1, $2, 2, 60)';
    it('needs scope worker_slots and no user; checks its arguments', async () => {
      await expect(
        withSystemTx(
          db,
          { scope: 'job_scheduler', reason: 'test', trace: testTraceOrigin() },
          (t) =>
            acquireWorkerSlot(t, { role: 'general', holder: 'h', maxSlots: 1, leaseSeconds: 60 }),
        ),
      ).rejects.toThrow();
      await asRole(tdb.pool, 'autopilot_app', randomUUID(), async (c) => {
        expect(await sqlState(c, call, ['general', 'h'])).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_worker', randomUUID(), async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'worker_slots', true)");
        expect(await sqlState(c, call, ['general', 'h'])).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'worker_slots', true)");
        expect(await sqlState(c, call, ['Bad Role', 'h'])).toBe('23514');
        expect(
          await sqlState(c, 'SELECT * FROM app_worker_slot_acquire($1, $2, 99, 60)', [
            'general',
            'h',
          ]),
        ).toBe('23514');
        expect(
          await sqlState(c, 'SELECT * FROM app_worker_slot_acquire($1, $2, 2, 5)', [
            'general',
            'h',
          ]),
        ).toBe('23514');
      });
    });

    it('gives the worker role no direct access to the table', async () => {
      await asRole(tdb.pool, 'autopilot_worker', null, async (c) => {
        await c.query("SELECT set_config('app.system_scope', 'worker_slots', true)");
        for (const sql of [
          'SELECT * FROM worker_slots',
          "INSERT INTO worker_slots (role, slot, lease_until) VALUES ('general', 0, now())",
          'UPDATE worker_slots SET holder = NULL',
          'DELETE FROM worker_slots',
        ])
          expect(await sqlState(c, sql), sql).toBe('42501');
      });
      await asRole(tdb.pool, 'autopilot_app', randomUUID(), async (c) => {
        expect(await sqlState(c, 'SELECT * FROM worker_slots')).toBe('42501');
      });
    });
  });
});
