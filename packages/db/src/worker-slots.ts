/**
 * Worker slots (T-702, executor identity). Run under system scope `worker_slots` through the
 * `app_worker_slot_*` SECURITY DEFINER functions (migration 0074); the worker role has no privilege on
 * the table. A task takes the lowest free slot of its role, renews the lease on a timer and gives the
 * slot back on shutdown; every renew, release and sweep finish is fenced on the lease id, so a stale
 * holder's late call changes nothing. A surviving task sweeps slots nobody holds any more.
 *
 * Timing contract (the caller enforces its half): a slot is taken over only 10 seconds after its lease
 * ended, so the holder must stop itself before `leaseSeconds - 20` seconds pass since it started the
 * renewal that last succeeded.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** Seconds a taker waits past `lease_until` (fixed in the functions). */
export const SLOT_TAKEOVER_GRACE_SECONDS = 10;
/** Seconds before `lease_until` a holder stops itself (the worker enforces it). */
export const SLOT_HOLDER_MARGIN_SECONDS = 20;

export interface SlotLease {
  readonly role: string;
  readonly slot: number;
  readonly leaseId: string;
}

type LeaseRow = {
  o_slot: number;
  o_lease_id: string;
  o_lease_until: Date | string;
};

const toLease = (role: string, row: LeaseRow | undefined): SlotLease | undefined =>
  row === undefined ? undefined : { role, slot: row.o_slot, leaseId: row.o_lease_id };

/** The lowest free slot below `maxSlots`, or undefined when every one is held. */
export async function acquireWorkerSlot(
  tx: Tx,
  opts: { role: string; holder: string; maxSlots: number; leaseSeconds: number },
): Promise<SlotLease | undefined> {
  const res = await tx.execute<LeaseRow>(sql`
    SELECT o_slot, o_lease_id, o_lease_until
      FROM app_worker_slot_acquire(${opts.role}, ${opts.holder}, ${opts.maxSlots}::int, ${opts.leaseSeconds}::int)`);
  return toLease(opts.role, res.rows[0]);
}

/** Extends the lease; false when it is no longer held (the caller must stop at once). */
export async function renewWorkerSlot(
  tx: Tx,
  lease: SlotLease,
  leaseSeconds: number,
): Promise<boolean> {
  const res = await tx.execute<{ until: Date | string | null }>(sql`
    SELECT app_worker_slot_renew(${lease.role}, ${lease.slot}::int, ${lease.leaseId}::uuid, ${leaseSeconds}::int) AS until`);
  return res.rows[0]?.until != null;
}

/** Gives the slot back; false when the lease was not held. */
export async function releaseWorkerSlot(tx: Tx, lease: SlotLease): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(sql`
    SELECT app_worker_slot_release(${lease.role}, ${lease.slot}::int, ${lease.leaseId}::uuid) AS ok`);
  return res.rows[0]?.ok === true;
}

/** Takes the lease of one orphaned slot (not held, quiet for a lease length, not swept since). */
export async function claimOrphanSlot(
  tx: Tx,
  opts: { role: string; holder: string; leaseSeconds: number },
): Promise<SlotLease | undefined> {
  const res = await tx.execute<LeaseRow>(sql`
    SELECT o_slot, o_lease_id, o_lease_until
      FROM app_worker_slot_sweep_claim(${opts.role}, ${opts.holder}, ${opts.leaseSeconds}::int)`);
  return toLease(opts.role, res.rows[0]);
}

/** Ends a sweep: records the slot as swept and gives it back; false when the lease was lost. */
export async function finishOrphanSweep(tx: Tx, lease: SlotLease): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(sql`
    SELECT app_worker_slot_sweep_finish(${lease.role}, ${lease.slot}::int, ${lease.leaseId}::uuid) AS ok`);
  return res.rows[0]?.ok === true;
}
