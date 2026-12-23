/**
 * Discovery scheduler (T-301). One tick claims the boards that are due, refreshes
 * each through its connector (conditional request with the stored ETag), hands
 * the normalized jobs to a sink, and records the outcome so failing boards back
 * off. Network work happens outside any database transaction: the store claims
 * in one transaction and records in another.
 *
 * T-714 §3, §4: a 304, or a 200 whose listing hash is the stored one, stores nothing and costs no
 * detail call. Otherwise detail is fetched only for new or changed postings (and the day's sweep
 * bucket); unchanged postings are only marked seen. Each outcome carries the board's next interval.
 */
import {
  dueInSeconds,
  listingHash,
  MIN_INTERVAL_S,
  nextInterval,
  postingHash,
  sweepBucketOf,
  type ListingChange,
} from './cadence.js';
import type { Fetcher } from './fetcher.js';
import {
  HostBudgetExhausted,
  HostBudgetUnavailable,
  type SharedHostLimiter,
} from './host-budget.js';
import {
  discoveryClient,
  toJobRecord,
  type BoardRef,
  type ConnectorRegistry,
  type JobRecord,
} from './connector.js';
import type { RobotsCache } from './robots.js';

export const BOARD_REFRESH_MS = 60 * 60 * 1000;
export const BOARD_BACKOFF_MAX_MS = 7 * 24 * 60 * 60 * 1000;

/** Delay before a board is due again, given its consecutive failures. */
export function nextCheckDelayMs(failureCount: number): number {
  return Math.min(BOARD_REFRESH_MS * 2 ** Math.min(failureCount, 16), BOARD_BACKOFF_MAX_MS);
}

/** When the board is due next (T-714 §3.2): the new interval and the jittered delay, seconds. */
export interface Cadence {
  readonly intervalS: number;
  readonly dueInS: number;
}

export type BoardOutcome =
  | {
      readonly status: 'ok';
      readonly etag: string | null;
      readonly lastModified: string | null;
      /** Hash of this listing (T-714 §3.1). */
      readonly listingHash: string;
      /** The listing differs from the stored one (false on a sweep of an unchanged listing). */
      readonly changed: boolean;
      /** Records stored in full (new, changed or swept postings, or every posting without detail). */
      readonly jobs: number;
      /** Postings whose list entry was unchanged: only their last-seen time moves. */
      readonly unchanged: number;
      readonly details: number;
      /** This refresh ran the day's detail sweep bucket. */
      readonly swept: boolean;
      readonly next: Cadence;
    }
  | {
      /** A 304, or a 200 whose listing hash is the stored one. Nothing is stored. */
      readonly status: 'not_modified';
      readonly next: Cadence;
      /** New validators from a 200 with an unchanged listing, to send next time. */
      readonly etag?: string;
      readonly lastModified?: string;
    }
  | { readonly status: 'unsupported' }
  | { readonly status: 'failed'; readonly error: string }
  /**
   * T-714: the shared host budget refused (hourly cap, a long pause, or the store is down). The
   * board is not recorded: it stays claimed and comes due again after one interval, with its
   * health and failure count untouched.
   */
  | {
      readonly status: 'deferred';
      readonly reason: 'hourly_cap' | 'paused' | 'budget_unavailable';
    };

/** Outcomes the board store records; a deferred board is left as claimed. */
export type RecordedOutcome = Exclude<BoardOutcome, { readonly status: 'deferred' }>;

export interface BoardStore {
  /** Claims up to `limit` due boards so no other worker refreshes them concurrently. */
  claimDue(limit: number): Promise<readonly BoardRef[]>;
  record(board: BoardRef, outcome: RecordedOutcome): Promise<void>;
  /**
   * T-714 §4: externalId -> stored listing hash for the board's jobs, in one query. Without it
   * every posting is treated as new, so every detail is fetched.
   */
  listingHashes?(board: BoardRef): Promise<ReadonlyMap<string, string>>;
}

/** A listed posting whose list entry is unchanged: the sink only marks it seen (T-714 §4). */
export interface UnchangedPosting {
  readonly sourceKey: string;
  readonly externalId: string;
  readonly listingHash: string;
}

export interface JobSink {
  /**
   * Every record carries termsFlags; the sink stores them on the job row. `unchanged` postings
   * were listed too: the sink marks them seen in the same transaction, without touching content.
   */
  upsert(
    board: BoardRef,
    jobs: readonly JobRecord[],
    unchanged?: readonly UnchangedPosting[],
  ): Promise<void>;
}

export interface TickDeps {
  readonly store: BoardStore;
  readonly registry: ConnectorRegistry;
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
  readonly sink: JobSink;
  readonly signal?: AbortSignal;
  /** T-714: when set, a tick checks the shared budget answers before it claims any board. */
  readonly shared?: Pick<SharedHostLimiter, 'ready'>;
  /** Jitter source for the next due time, [0, 1). Tests pin it. */
  readonly random?: () => number;
}

export interface TickSummary {
  readonly boards: number;
  readonly ok: number;
  readonly notModified: number;
  readonly failed: number;
  readonly unsupported: number;
  readonly deferred: number;
  readonly jobs: number;
  /** True when the shared budget did not answer: nothing was claimed or fetched (fail closed). */
  readonly budgetUnavailable: boolean;
}

/** Error text safe to store: the error's class and code, never a body or URL. */
function describe(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? `${err.name}:${code}` : err.name;
  }
  return 'unknown';
}

export async function refreshBoard(deps: TickDeps, board: BoardRef): Promise<BoardOutcome> {
  const connector = deps.registry.forAts(board.ats);
  if (!connector) return { status: 'unsupported' };
  const client = discoveryClient(deps.fetcher, connector.mode, deps.robots);
  const cadence = (change: ListingChange): Cadence => {
    const intervalS = nextInterval(board.refreshIntervalS ?? MIN_INTERVAL_S, change, {
      hasDemand: board.hasDemand === true,
    });
    return { intervalS, dueInS: dueInSeconds(intervalS, deps.random) };
  };
  const sweepBucket = board.sweepBucket ?? null;
  const sweeping = connector.fetchDetail !== undefined && sweepBucket !== null;
  // A sweep, and a pending closure (T-706), need the listing itself: no validators, no skip.
  const fullListing = sweeping || board.closurePending === true;
  try {
    const listed = await connector.list(
      fullListing ? { ...board, etag: null, lastModified: null } : board,
      client,
      deps.signal,
    );
    if (listed.notModified) return { status: 'not_modified', next: cadence('unchanged') };
    const hashed = listed.postings.map((posting) => ({ posting, hash: postingHash(posting) }));
    const boardHash = listingHash(
      hashed.map(({ posting, hash }) => ({ externalId: posting.externalId, hash })),
    );
    const changed = board.listingHash !== boardHash;
    if (!changed && !fullListing) {
      return {
        status: 'not_modified',
        next: cadence('unchanged'),
        ...(listed.etag === undefined ? {} : { etag: listed.etag }),
        ...(listed.lastModified === undefined ? {} : { lastModified: listed.lastModified }),
      };
    }
    const known: ReadonlyMap<string, string> =
      connector.fetchDetail !== undefined && deps.store.listingHashes !== undefined
        ? await deps.store.listingHashes(board)
        : new Map();
    const jobs: JobRecord[] = [];
    const unchanged: UnchangedPosting[] = [];
    let details = 0;
    for (const { posting, hash } of hashed) {
      if (connector.fetchDetail === undefined) {
        jobs.push(toJobRecord(connector, posting, board, hash));
        continue;
      }
      const due =
        known.get(posting.externalId) !== hash ||
        (sweeping && sweepBucketOf(posting.externalId) === sweepBucket);
      if (!due) {
        unchanged.push({
          sourceKey: connector.source.key,
          externalId: posting.externalId,
          listingHash: hash,
        });
        continue;
      }
      const full = await connector.fetchDetail(posting, client, deps.signal);
      details += 1;
      jobs.push(toJobRecord(connector, full, board, hash));
    }
    await deps.sink.upsert(board, jobs, unchanged);
    return {
      status: 'ok',
      etag: listed.etag ?? null,
      lastModified: listed.lastModified ?? null,
      listingHash: boardHash,
      changed,
      jobs: jobs.length,
      unchanged: unchanged.length,
      details,
      swept: sweeping,
      next: cadence(changed ? 'changed' : 'unchanged'),
    };
  } catch (err) {
    if (err instanceof HostBudgetExhausted) return { status: 'deferred', reason: err.reason };
    if (err instanceof HostBudgetUnavailable) {
      return { status: 'deferred', reason: 'budget_unavailable' };
    }
    return { status: 'failed', error: describe(err) };
  }
}

const EMPTY_SUMMARY: TickSummary = {
  boards: 0,
  ok: 0,
  notModified: 0,
  failed: 0,
  unsupported: 0,
  deferred: 0,
  jobs: 0,
  budgetUnavailable: false,
};

/** Runs one scheduler tick. Boards are refreshed concurrently; the host limiter paces them. */
export async function runDiscoveryTick(deps: TickDeps, limit = 50): Promise<TickSummary> {
  if (deps.shared) {
    try {
      await deps.shared.ready();
    } catch (err) {
      if (!(err instanceof HostBudgetUnavailable)) throw err;
      return { ...EMPTY_SUMMARY, budgetUnavailable: true };
    }
  }
  const boards = await deps.store.claimDue(limit);
  const outcomes = await Promise.all(
    boards.map(async (board) => {
      const outcome = await refreshBoard(deps, board);
      if (outcome.status !== 'deferred') await deps.store.record(board, outcome);
      return outcome;
    }),
  );
  const count = (s: BoardOutcome['status']) => outcomes.filter((o) => o.status === s).length;
  return {
    boards: boards.length,
    ok: count('ok'),
    notModified: count('not_modified'),
    failed: count('failed'),
    unsupported: count('unsupported'),
    deferred: count('deferred'),
    budgetUnavailable: outcomes.some(
      (o) => o.status === 'deferred' && o.reason === 'budget_unavailable',
    ),
    jobs: outcomes.reduce((n, o) => n + (o.status === 'ok' ? o.jobs : 0), 0),
  };
}
