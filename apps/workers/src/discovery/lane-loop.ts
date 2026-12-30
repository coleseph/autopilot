/**
 * T-950 §D2, D6: the crawl's lane loops. Each lane has a fixed number of slots; a free slot claims
 * the next due board of its lane (one numbered lease), refreshes it under the lane's deadline,
 * writes the result in the fenced transaction, and claims again at once. With nothing due, the
 * lane sleeps until its earliest due time (at most 30 seconds) or until `NOTIFY crawl_due`.
 *
 * Slots are per lane and fixed, so a lane whose every source hangs fills only its own slots, and
 * every board in it ends at its deadline with a `failed` outcome and the usual backoff. A refresh
 * holds no database connection while it fetches: the claim, the lease renewals and the fenced
 * commit are each their own short transaction.
 */
import {
  laneBacklog,
  mostPausedHost,
  nextDueAt,
  type BoardLease,
  type DataAccess,
  type DetailBatch,
  type LaneBacklog,
  type PausedHost,
} from '@autopilot/db';
import { currentOrigin, withSystemTrace } from '@autopilot/observability';
import {
  budgetFor,
  claimFairly,
  CRAWL_LANES,
  DETAIL_BATCH,
  HostBudgetUnavailable,
  hostKeyOf,
  hostShare,
  HostTurns,
  settleBoard,
  SHAPE_CHANGED,
  type BoardOutcome,
  type BoardRef,
  type ConnectorRegistry,
  type CrawlLane,
  type DiscoveryRuntime,
  type LaneSettings,
} from '@autopilot/sources';
import { runCompanyPages } from '../registry/company-pages.js';
import { claimDetails, runClaimedBatch, type DetailStepResult } from './detail-step.js';
import {
  dbBoardStore,
  ensureFeedBoardRows,
  ensureSources,
  type BoardStoreOptions,
  type LeaseTimers,
} from './tick.js';

/** The longest a lane sleeps with nothing due. */
const LANE_IDLE_MAX_MS = 30_000;
/** The shortest: a board that comes due within this is claimed after this long, not in a spin. */
const LANE_IDLE_MIN_MS = 250;

/** The loops' time source; tests run it on a simulated clock. */
export interface LaneClock extends LeaseTimers {
  now(): Date;
  /** Resolves after `ms`, or at once when `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

const SYSTEM_LANE_CLOCK: LaneClock = {
  now: () => new Date(),
  sleep: (ms, signal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const done = (): void => {
        clearTimeout(t);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const t = setTimeout(done, ms);
      signal.addEventListener('abort', done, { once: true });
    }),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

/** What a lane reports; `crawl.lane.*` in the logs. */
export type LaneEvent =
  | {
      readonly kind: 'refresh';
      readonly lane: CrawlLane;
      readonly outcome: string;
      readonly ms: number;
    }
  | { readonly kind: 'timeout' | 'lease_lost'; readonly lane: CrawlLane }
  /** T-822: a board's listing was mostly unreadable, so the hiring system `ats` changed its shape. */
  | { readonly kind: 'shape_failed'; readonly lane: CrawlLane; readonly ats: string }
  /** T-822: postings of one refresh that were set aside or stored after a repair. */
  | {
      readonly kind: 'postings';
      readonly lane: CrawlLane;
      readonly ats: string;
      readonly quarantined: number;
      readonly repaired: number;
    }
  /** T-821: one detail batch (`crawl.detail.*`). */
  | { readonly kind: 'detail'; readonly lane: CrawlLane; readonly batch: DetailStepResult }
  | { readonly kind: 'company_pages'; readonly checked: number; readonly failed: boolean }
  | { readonly kind: 'backlog'; readonly backlog: LaneBacklog }
  | { readonly kind: 'paused_host'; readonly host: PausedHost | null }
  | { readonly kind: 'gauge_error' };

export interface LaneRunOptions extends Pick<BoardStoreOptions, 'onLeaseLost' | 'onPauseEvent'> {
  readonly data: DataAccess;
  readonly registry: ConnectorRegistry;
  /** One discovery runtime per lane: the lane's request timeout lives in its fetcher. */
  readonly runtimeFor: (lane: CrawlLane) => DiscoveryRuntime;
  readonly lanes?: readonly CrawlLane[];
  readonly settings?: Readonly<Record<CrawlLane, LaneSettings>>;
  /** Holder id of this process's leases. */
  readonly worker: string;
  readonly clock?: LaneClock;
  /** Called when `NOTIFY crawl_due` arrives; the loop passes the function that wakes sleeping lanes. */
  readonly listen?: (wake: () => void) => Promise<{ close(): Promise<void> } | undefined>;
  readonly onEvent?: (event: LaneEvent) => void;
  /** The longest an idle lane sleeps; 30 seconds unless a dev or test stack scales time down. */
  readonly idleMaxMs?: number;
  /** How often users' pending careers pages are checked (T-951); 0 turns it off. */
  readonly companyPagesEveryMs?: number;
  /** How often the backlog gauges are sampled; 0 turns them off. */
  readonly gaugeEveryMs?: number;
  readonly signal: AbortSignal;
}

/** The lanes this worker runs: `source_finding` is reserved until T-971 and has nothing to claim. */
const DEFAULT_LANES: readonly CrawlLane[] = ['ats_feed', 'company_site', 'job_board'];

/** Runs every lane until `signal` aborts. Rejects when a loop fails (database gone). */
export async function runLanes(opts: LaneRunOptions): Promise<void> {
  const clock = opts.clock ?? SYSTEM_LANE_CLOCK;
  const settings = opts.settings ?? CRAWL_LANES;
  const sourceIds = await ensureSources(opts.data, opts.registry);
  await ensureFeedBoardRows(opts.data, opts.registry);
  const sleepers = new Map<CrawlLane, Promise<void>>();
  const latch = wakeLatch();
  const listener = await opts.listen?.(latch.wake);
  const idle = (lane: CrawlLane): Promise<void> => {
    // One query per lane, shared by every idle slot of it, and a notification ends it early.
    const existing = sleepers.get(lane);
    if (existing !== undefined) return existing;
    const p = (async () => {
      const ms = await sleepMs(opts.data, lane, clock, opts.idleMaxMs ?? LANE_IDLE_MAX_MS);
      const stop = new AbortController();
      const end = (): void => {
        stop.abort();
      };
      opts.signal.addEventListener('abort', end, { once: true });
      try {
        await Promise.race([clock.sleep(ms, stop.signal), latch.next()]);
      } finally {
        opts.signal.removeEventListener('abort', end);
        stop.abort();
        sleepers.delete(lane);
      }
    })();
    sleepers.set(lane, p);
    return p;
  };
  const loops: Promise<void>[] = [];
  for (const lane of opts.lanes ?? DEFAULT_LANES) {
    const cfg = settings[lane];
    const store = dbBoardStore(opts.data, sourceIds, {
      worker: `${opts.worker}:${lane}`,
      lane,
      leaseSeconds: cfg.leaseSeconds,
      now: () => clock.now(),
      timers: clock,
      onLeaseLost: (lease: BoardLease) => {
        opts.onEvent?.({ kind: 'lease_lost', lane });
        opts.onLeaseLost?.(lease);
      },
      ...(opts.onPauseEvent === undefined ? {} : { onPauseEvent: opts.onPauseEvent }),
    });
    const runtime = opts.runtimeFor(lane);
    const turns = fairTurns(cfg, store);
    for (let i = 0; i < cfg.slots; i += 1)
      loops.push(slotLoop({ lane, cfg, store, runtime, idle, clock, opts, turns }));
  }
  if ((opts.gaugeEveryMs ?? 60_000) > 0) loops.push(gaugeLoop(opts, clock));
  if ((opts.companyPagesEveryMs ?? 60_000) > 0) loops.push(companyPagesLoop(opts, clock));
  try {
    await Promise.all(loops);
  } finally {
    await listener?.close();
  }
}

interface Slot {
  readonly lane: CrawlLane;
  readonly cfg: LaneSettings;
  readonly store: ReturnType<typeof dbBoardStore>;
  readonly runtime: DiscoveryRuntime;
  readonly idle: (lane: CrawlLane) => Promise<void>;
  readonly clock: LaneClock;
  readonly opts: LaneRunOptions;
  readonly turns: FairTurns;
}

/** T-823: the lane's fair turns between hosts, for the slots of this worker. */
interface FairTurns {
  /** Claims one board for a free slot; the board's host then counts one slot until `done`. */
  claim(): Promise<BoardRef | undefined>;
  done(board: BoardRef): void;
  /**
   * T-821: claims a detail batch for a slot that found no board. The claim leaves alone the hosts
   * at their share, and the batch's host counts one slot until `doneHost`.
   */
  claimDetail(
    claim: (skipHosts: readonly string[]) => Promise<DetailBatch | null>,
  ): Promise<DetailBatch | null>;
  doneHost(host: string): void;
}

function fairTurns(cfg: LaneSettings, store: ReturnType<typeof dbBoardStore>): FairTurns {
  const turns = new HostTurns((host) => hostShare(cfg.slots, budgetFor(host)));
  // One claim at a time per lane and worker, so two free slots never both take the last turn of
  // a host. A claim is one short transaction.
  let line: Promise<unknown> = Promise.resolve();
  return {
    claim: () => {
      const next = line.then(() =>
        claimFairly(turns, hostKeyOf, (filter) => store.claimDue(1, filter)),
      );
      line = next.catch(() => undefined);
      return next;
    },
    done: (board) => {
      turns.give(hostKeyOf(board));
    },
    claimDetail: (claim) => {
      const next = line.then(async () => {
        const batch = await claim(turns.full());
        if (batch !== null) turns.take(batch.board.hostKey);
        return batch;
      });
      line = next.catch(() => undefined);
      return next;
    },
    doneHost: (host) => {
      turns.give(host);
    },
  };
}

async function slotLoop(s: Slot): Promise<void> {
  const { lane, cfg, store, runtime, clock, opts } = s;
  const deps = {
    store,
    registry: opts.registry,
    fetcher: runtime.fetcher,
    robots: runtime.robots,
    // Boards are written through the store's fenced commit, never through this sink.
    sink: { upsert: () => Promise.reject(new Error('the lane loop commits through the store')) },
    ...(runtime.shared === undefined ? {} : { shared: runtime.shared }),
  };
  while (!opts.signal.aborted) {
    if (runtime.shared !== undefined) {
      try {
        await runtime.shared.ready();
      } catch (err) {
        if (!(err instanceof HostBudgetUnavailable)) throw err;
        // Fail closed: nothing is claimed or fetched until the shared budget answers.
        await s.idle(lane);
        continue;
      }
    }
    const board = await s.turns.claim();
    if (board === undefined) {
      // T-821 D5: lists first. Only a slot that found no board to list reads details, so while a
      // host's lists are behind, every turn of that host goes to a list.
      if (!(await detailTurn(s))) await s.idle(lane);
      continue;
    }
    const started = clock.now().getTime();
    const deadline = new AbortController();
    const timer = clock.setTimeout(() => {
      deadline.abort(new Error('board deadline'));
    }, cfg.deadlineSeconds * 1000);
    try {
      const outcome = await withSystemTrace('crawl_board', () =>
        settleBoard(
          // T-823: the limiters defer a board whose host only opens after this deadline.
          { ...deps, signal: deadline.signal, deadlineAtMs: started + cfg.deadlineSeconds * 1000 },
          board,
        ),
      );
      if (deadline.signal.aborted) opts.onEvent?.({ kind: 'timeout', lane });
      opts.onEvent?.({
        kind: 'refresh',
        lane,
        outcome: outcome.status,
        ms: clock.now().getTime() - started,
      });
      reportPostings(opts, lane, board.ats, outcome);
    } finally {
      clock.clearTimeout(timer);
      s.turns.done(board);
    }
  }
}

/** T-821: one detail batch for a free slot. False when the lane has no detail to read now. */
async function detailTurn(s: Slot): Promise<boolean> {
  const { lane, cfg, runtime, clock, opts } = s;
  const base = {
    data: opts.data,
    registry: opts.registry,
    runtime,
    lane,
    worker: `${opts.worker}:${lane}`,
    leaseSeconds: cfg.leaseSeconds,
    limit: DETAIL_BATCH,
    now: () => clock.now(),
    timers: clock,
  };
  const batch = await s.turns.claimDetail((skipHosts) => claimDetails({ ...base, skipHosts }));
  if (batch === null) return false;
  const deadline = new AbortController();
  const deadlineAtMs = clock.now().getTime() + cfg.deadlineSeconds * 1000;
  const timer = clock.setTimeout(() => {
    deadline.abort(new Error('detail batch deadline'));
  }, cfg.deadlineSeconds * 1000);
  try {
    const done = await withSystemTrace('crawl_detail', () =>
      runClaimedBatch({ ...base, deadlineAtMs, signal: deadline.signal }, batch),
    );
    opts.onEvent?.({ kind: 'detail', lane, batch: done });
  } finally {
    clock.clearTimeout(timer);
    s.turns.doneHost(batch.board.hostKey);
  }
  return true;
}

/** T-822: what a refresh set aside or repaired, and a listing that was mostly unreadable. */
export function reportPostings(
  opts: Pick<LaneRunOptions, 'onEvent'>,
  lane: CrawlLane,
  ats: string,
  outcome: BoardOutcome,
): void {
  if (outcome.status === 'failed' && outcome.error === SHAPE_CHANGED) {
    opts.onEvent?.({ kind: 'shape_failed', lane, ats });
  } else if (outcome.status === 'ok') {
    const quarantined = outcome.quarantined ?? 0;
    const repaired = outcome.repaired ?? 0;
    if (quarantined + repaired > 0)
      opts.onEvent?.({ kind: 'postings', lane, ats, quarantined, repaired });
  }
}

/** How long a lane with nothing to claim sleeps: until its next board is due, within 0.25 to 30 s. */
async function sleepMs(
  data: DataAccess,
  lane: CrawlLane,
  clock: LaneClock,
  maxMs: number,
): Promise<number> {
  const now = clock.now();
  const due = await withSystemTrace('crawl_lane', () =>
    data.withSystemTx(
      { scope: 'discovery', reason: 'next due board', trace: currentOrigin() },
      (tx) => nextDueAt(tx, lane, now),
    ),
  );
  const wait = due === null ? maxMs : due.getTime() - now.getTime();
  return Math.min(maxMs, Math.max(LANE_IDLE_MIN_MS, wait));
}

async function sampleGauges(opts: LaneRunOptions, now: Date): Promise<void> {
  // The lanes run outside any request or job span, so each query opens its own system trace.
  const rows = await withSystemTrace('crawl_lane', () =>
    opts.data.withSystemTx(
      { scope: 'discovery', reason: 'lane backlog', trace: currentOrigin() },
      (tx) => laneBacklog(tx, now),
    ),
  );
  for (const backlog of rows) opts.onEvent?.({ kind: 'backlog', backlog });
  const host = await withSystemTrace('crawl_lane', () =>
    opts.data.withSystemTx(
      { scope: 'discovery', reason: 'paused hosts', trace: currentOrigin() },
      (tx) => mostPausedHost(tx, now),
    ),
  );
  opts.onEvent?.({ kind: 'paused_host', host });
}

/**
 * A metrics query must never stop the lanes (a bad gauge query once ended every loop): an error is
 * reported as a `gauge_error` event and the next sample tries again.
 */
async function gaugeLoop(opts: LaneRunOptions, clock: LaneClock): Promise<void> {
  const every = opts.gaugeEveryMs ?? 60_000;
  while (!opts.signal.aborted) {
    try {
      await sampleGauges(opts, clock.now());
    } catch {
      opts.onEvent?.({ kind: 'gauge_error' });
    }
    await clock.sleep(every, opts.signal);
  }
}

/**
 * T-951: users' careers pages are checked on the company-site lane's fetch stack (SSRF guard,
 * robots, shared host budget), a few at a time. A failure is reported and the loop goes on.
 */
async function companyPagesLoop(opts: LaneRunOptions, clock: LaneClock): Promise<void> {
  const every = opts.companyPagesEveryMs ?? 60_000;
  const runtime = opts.runtimeFor('company_site');
  while (!opts.signal.aborted) {
    try {
      const done = await withSystemTrace('crawl_lane', () =>
        runCompanyPages(opts.data, opts.registry, runtime, () => clock.now().getTime()),
      );
      if (done.checked > 0)
        opts.onEvent?.({ kind: 'company_pages', checked: done.checked, failed: false });
    } catch {
      opts.onEvent?.({ kind: 'company_pages', checked: 0, failed: true });
    }
    await clock.sleep(every, opts.signal);
  }
}

/** A latch the idle lanes wait on: `wake` ends the current wait and `next` hands out the next one. */
function wakeLatch(): { wake: () => void; next: () => Promise<void> } {
  let resolve: () => void = () => undefined;
  let current = new Promise<void>((r) => {
    resolve = r;
  });
  return {
    wake: () => {
      const done = resolve;
      current = new Promise<void>((r) => {
        resolve = r;
      });
      done();
    },
    next: () => current,
  };
}
