/**
 * Worker slots (T-702, design Q1). A task leases one slot number of its role and runs DBOS under that
 * slot's executor id, so a replacement task resumes its predecessor's workflows through DBOS's own
 * start-up recovery, and two tasks never run one executor id:
 *
 * - the lease lasts `leaseMs` and is renewed every `renewEveryMs`; a takeover happens only 10 s after it
 *   ended (the database enforces that);
 * - the holder keeps a local deadline of `leaseMs - marginMs` (20 s) counted from when it SENT the
 *   renewal that last succeeded, on a monotonic clock. If no renewal succeeds by then, or one reports
 *   the lease lost, it stops (`onLost`): a renewal that hangs neither fails nor succeeds, and the
 *   deadline alone ends the process before anyone else can take the slot;
 * - on shutdown the engine stops first and then the slot is released, fenced on the lease id;
 * - every task also sweeps: a slot nobody holds and nobody used for a lease length has its workflows
 *   recovered by the sweeper, which holds the slot's lease meanwhile. Scale-in therefore never strands work.
 */
import {
  acquireWorkerSlot,
  claimOrphanSlot,
  finishOrphanSweep,
  releaseWorkerSlot,
  renewWorkerSlot,
  type DataAccess,
  type SlotLease,
} from '@autopilot/db';
import type { TraceOrigin } from '@autopilot/contracts';
import { withSystemTrace, type Logger } from '@autopilot/observability';

export type SlotLog = Pick<Logger, 'info' | 'warn' | 'error'>;

/** Logged once per slot this task took over from a dead or scaled-in task: alarm on the rate. */
export const SLOT_RECOVERED_EVENT = 'worker.slot.recovered';
export const SLOT_ACQUIRED_EVENT = 'worker.slot.acquired';
export const SLOT_LOST_EVENT = 'worker.slot.lost';

export const SLOT_LEASE_MS = 60_000;
export const SLOT_RENEW_EVERY_MS = 10_000;
export const SLOT_MARGIN_MS = 20_000;
export const SLOT_SWEEP_EVERY_MS = 60_000;

export interface SlotStore {
  acquire(): Promise<SlotLease | undefined>;
  renew(lease: SlotLease): Promise<boolean>;
  release(lease: SlotLease): Promise<boolean>;
  claimOrphan(): Promise<SlotLease | undefined>;
  finishSweep(lease: SlotLease): Promise<boolean>;
}

/** The store over the database: audited acquire, release and sweep; renewals audited only on failure. */
export function dbSlotStore(
  data: DataAccess,
  opts: { role: string; holder: string; maxSlots: number; leaseSeconds?: number },
): SlotStore {
  const leaseSeconds = opts.leaseSeconds ?? SLOT_LEASE_MS / 1000;
  // Slot upkeep runs on its own timers, outside any job or workflow: each call is its own root span.
  const sys = <T>(
    reason: string,
    fn: (request: {
      readonly scope: 'worker_slots';
      readonly reason: string;
      readonly trace: TraceOrigin;
    }) => Promise<T>,
  ): Promise<T> =>
    withSystemTrace('worker_slots', (trace) => fn({ scope: 'worker_slots', reason, trace }));
  return {
    acquire: () =>
      sys('worker slot acquire', (request) =>
        data.withSystemTx(request, (tx) =>
          acquireWorkerSlot(tx, {
            role: opts.role,
            holder: opts.holder,
            maxSlots: opts.maxSlots,
            leaseSeconds,
          }),
        ),
      ),
    renew: (lease) =>
      sys('worker slot renew', (request) =>
        data.withSystemTxIfAny(
          request,
          (tx) => renewWorkerSlot(tx, lease, leaseSeconds),
          (ok) => (ok ? 0 : 1),
        ),
      ),
    release: (lease) =>
      sys('worker slot release', (request) =>
        data.withSystemTx(request, (tx) => releaseWorkerSlot(tx, lease)),
      ),
    claimOrphan: () =>
      sys('worker slot sweep', (request) =>
        data.withSystemTxIfAny(
          request,
          (tx) => claimOrphanSlot(tx, { role: opts.role, holder: opts.holder, leaseSeconds }),
          (lease) => (lease === undefined ? 0 : 1),
        ),
      ),
    finishSweep: (lease) =>
      sys('worker slot sweep finish', (request) =>
        data.withSystemTx(request, (tx) => finishOrphanSweep(tx, lease)),
      ),
  };
}

/** An error as a short token for a log line (never its message, which may carry a connection string). */
function errorToken(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/u.test(code)
    ? code
    : err instanceof Error
      ? err.name.slice(0, 64)
      : 'unknown';
}

export interface Timers {
  /** Monotonic milliseconds. */
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: Timers = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => {
    clearTimeout(h as NodeJS.Timeout);
  },
};

export interface HeldSlotOptions {
  readonly store: SlotStore;
  readonly log: SlotLog;
  /** Called once when the lease is lost or its deadline passes; must stop the engine and the process. */
  readonly onLost: (reason: string) => void;
  readonly timers?: Timers;
  readonly leaseMs?: number;
  readonly renewEveryMs?: number;
  readonly marginMs?: number;
}

export class SlotUnavailableError extends Error {
  constructor() {
    super('no worker slot became free: every slot of this role is held');
  }
}

/** The slot a task holds: renewed on a timer, given back by `release`. */
export class HeldSlot {
  private readonly timers: Timers;
  private readonly leaseMs: number;
  private readonly renewEveryMs: number;
  private readonly marginMs: number;
  private deadline: unknown;
  private renewTimer: unknown;
  private inFlight = false;
  private stopped = false;
  private lost = false;

  constructor(
    readonly lease: SlotLease,
    private readonly opts: HeldSlotOptions,
    startedAt: number,
  ) {
    this.timers = opts.timers ?? realTimers;
    this.leaseMs = opts.leaseMs ?? SLOT_LEASE_MS;
    this.renewEveryMs = opts.renewEveryMs ?? SLOT_RENEW_EVERY_MS;
    this.marginMs = opts.marginMs ?? SLOT_MARGIN_MS;
    this.armDeadline(startedAt);
    this.scheduleRenew();
  }

  get slot(): number {
    return this.lease.slot;
  }

  private armDeadline(from: number): void {
    if (this.deadline !== undefined) this.timers.clearTimeout(this.deadline);
    const ms = Math.max(0, from + this.leaseMs - this.marginMs - this.timers.now());
    this.deadline = this.timers.setTimeout(() => {
      this.lose('lease deadline passed without a successful renewal');
    }, ms);
  }

  private scheduleRenew(): void {
    if (this.stopped || this.lost) return;
    this.renewTimer = this.timers.setTimeout(() => {
      this.renew().catch((err: unknown) => {
        this.opts.log.warn('worker slot renewal crashed', {
          event: 'worker.slot.renew_failed',
          slot: this.slot,
          errorCode: errorToken(err),
        });
      });
    }, this.renewEveryMs);
  }

  /** Read through a method so a check after an await is not narrowed by what held before it. */
  private isDone(): boolean {
    return this.stopped || this.lost;
  }

  private async renew(): Promise<void> {
    if (this.isDone()) return;
    if (this.inFlight) {
      this.scheduleRenew();
      return;
    }
    this.inFlight = true;
    const sentAt = this.timers.now();
    try {
      const ok = await this.opts.store.renew(this.lease);
      if (this.isDone()) return;
      if (!ok) this.lose('lease no longer held');
      else this.armDeadline(sentAt);
    } catch (err) {
      // A failed renewal is not fatal by itself: the deadline decides.
      this.opts.log.warn('worker slot renewal failed', {
        event: 'worker.slot.renew_failed',
        slot: this.slot,
        errorCode: errorToken(err),
      });
    } finally {
      this.inFlight = false;
      this.scheduleRenew();
    }
  }

  private lose(reason: string): void {
    if (this.lost || this.stopped) return;
    this.lost = true;
    this.clear();
    this.opts.log.error('worker slot lost', {
      event: SLOT_LOST_EVENT,
      slot: this.slot,
      outcome: reason,
    });
    this.opts.onLost(reason);
  }

  private clear(): void {
    if (this.deadline !== undefined) this.timers.clearTimeout(this.deadline);
    if (this.renewTimer !== undefined) this.timers.clearTimeout(this.renewTimer);
    this.deadline = undefined;
    this.renewTimer = undefined;
  }

  /** Stops renewing and gives the slot back (call after the engine has stopped). */
  async release(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.clear();
    if (this.lost) return;
    try {
      await this.opts.store.release(this.lease);
    } catch (err) {
      // The lease runs out by itself and the slot is taken over after the grace period.
      this.opts.log.warn('worker slot release failed', {
        event: 'worker.slot.release_failed',
        slot: this.slot,
        errorCode: errorToken(err),
      });
    }
  }
}

/**
 * Takes a slot, retrying while every slot is held (a rolling deploy starts the new task before the old
 * one stops) for up to `waitMs`. Throws `SlotUnavailableError` after that, so the task fails to start.
 */
export async function acquireSlot(
  opts: HeldSlotOptions & { readonly waitMs?: number; readonly retryMs?: number },
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<HeldSlot> {
  const timers = opts.timers ?? realTimers;
  const waitMs = opts.waitMs ?? 120_000;
  const retryMs = opts.retryMs ?? 2_000;
  const begun = timers.now();
  for (;;) {
    const sentAt = timers.now();
    const lease = await opts.store.acquire();
    if (lease !== undefined) {
      opts.log.info('worker slot acquired', {
        event: SLOT_ACQUIRED_EVENT,
        role: lease.role,
        slot: lease.slot,
      });
      return new HeldSlot(lease, opts, sentAt);
    }
    if (timers.now() - begun >= waitMs) throw new SlotUnavailableError();
    await sleep(retryMs);
  }
}

export interface SweeperOptions {
  readonly store: SlotStore;
  readonly log: SlotLog;
  /** Re-queues the slot's executor's unfinished workflows here; returns how many. */
  readonly recover: (slot: number) => Promise<number>;
  readonly everyMs?: number;
  readonly timers?: Timers;
}

/** Recovers orphaned slots now and then; `stop` waits for a sweep in progress. */
export function startSlotSweeper(opts: SweeperOptions): {
  stop(): Promise<void>;
  sweepOnce(): Promise<boolean>;
} {
  const timers = opts.timers ?? realTimers;
  const every = opts.everyMs ?? SLOT_SWEEP_EVERY_MS;
  let handle: unknown;
  let running: Promise<boolean> = Promise.resolve(false);
  let stopped = false;

  const sweepOnce = async (): Promise<boolean> => {
    const lease = await opts.store.claimOrphan();
    if (lease === undefined) return false;
    try {
      const recovered = await opts.recover(lease.slot);
      await opts.store.finishSweep(lease);
      opts.log.warn('recovered an orphaned worker slot', {
        event: SLOT_RECOVERED_EVENT,
        slot: lease.slot,
        count: recovered,
      });
    } catch (err) {
      // The sweeper's lease runs out and the slot is swept again later.
      opts.log.error('worker slot recovery failed', {
        event: 'worker.slot.recover_failed',
        slot: lease.slot,
        errorCode: errorToken(err),
      });
    }
    return true;
  };
  const tick = (): void => {
    if (stopped) return;
    running = sweepOnce()
      .catch((err: unknown) => {
        opts.log.warn('worker slot sweep failed', {
          event: 'worker.slot.sweep_failed',
          errorCode: errorToken(err),
        });
        return false;
      })
      .finally(() => {
        if (!stopped) handle = timers.setTimeout(tick, every);
      });
  };
  // Jitter the first sweep so tasks started together do not all claim at once.
  handle = timers.setTimeout(tick, Math.floor(every / 2 + Math.random() * (every / 2)));
  return {
    sweepOnce,
    stop: async () => {
      stopped = true;
      if (handle !== undefined) timers.clearTimeout(handle);
      await running;
    },
  };
}
