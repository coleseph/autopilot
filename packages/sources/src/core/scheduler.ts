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
import type { CrawlFailReason } from '@autopilot/contracts';
import {
  dueInSeconds,
  listingHash,
  MIN_INTERVAL_S,
  nextInterval,
  postingHash,
  type ListingChange,
} from './cadence.js';
import { CrawlChallengeError } from './challenge.js';
import { crawlFailReason } from './fail-reason.js';
import type { Fetcher } from './fetcher.js';
import {
  HostBudgetExhausted,
  HostBudgetUnavailable,
  type SharedHostLimiter,
} from './host-budget.js';
import {
  discoveryClient,
  RobotsDisallowed,
  type BoardRef,
  type ConnectorRegistry,
  type JobRecord,
} from './connector.js';
import type { ClaimFilter } from './host-turns.js';
import { laneOf } from './lanes.js';
import { collectPostings, type DetailWant, type UnchangedPosting } from './posting-collect.js';
import {
  createLinkProbe,
  shapeChanged,
  type LinkProbe,
  type QuarantinedPosting,
  type RepairCode,
} from './posting-repair.js';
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
      /**
       * T-821: details queued because a stored posting's list entry changed; until each is read
       * that posting's form cannot be used. Present when there are any.
       */
      readonly changedDetails?: number;
      /** This refresh ran the day's detail sweep bucket. */
      readonly swept: boolean;
      /** T-822: postings set aside because they could not be read; present when there are any. */
      readonly quarantined?: number;
      /** T-822: postings stored after a repair, and each repair made by code; present when any. */
      readonly repaired?: number;
      readonly repairs?: Partial<Record<RepairCode, number>>;
      readonly next: Cadence;
      /**
       * T-950 §D3: present only when the store commits a refresh itself (`BoardStore.commit`): the
       * postings to store, written in the same transaction as this outcome.
       */
      readonly write?: RefreshWrite;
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
  /** T-828 D1: `reason` is from the closed list; `error` stays the class and code for the board's text. */
  | { readonly status: 'failed'; readonly error: string; readonly reason?: CrawlFailReason }
  /**
   * T-950 §D5: a bot check or a robots.txt refusal. The board pauses until a review (the store
   * decides the length, doubling per pause); `hostWide` also holds the host, because one careers
   * page behind a check usually means the whole site is, or the refused path is the site root.
   * Nothing is retried, with other headers or otherwise.
   */
  | {
      readonly status: 'paused';
      readonly reason: 'robots_disallowed' | 'bot_check';
      readonly hostWide: boolean;
    }
  /**
   * T-714: the shared host budget refused (hourly cap, a pause, or the store is down), or the
   * refresh was abandoned while it waited in the host's line (T-823, `waiting`). The board is not
   * recorded: it is given back with its health and failure count untouched.
   */
  | {
      readonly status: 'deferred';
      readonly reason: 'hourly_cap' | 'paused' | 'waiting' | 'budget_unavailable';
      /** T-950 §D4: when the host is open again, epoch ms; absent when the budget is down. */
      readonly retryAtMs?: number;
    };

/** Outcomes the board store records; a deferred board is left as claimed. */
export type RecordedOutcome = Exclude<BoardOutcome, { readonly status: 'deferred' }>;

/** What one refresh stores (T-950 §D3): written, with its outcome, in one fenced transaction. */
export interface RefreshWrite {
  readonly jobs: readonly JobRecord[];
  readonly unchanged: readonly UnchangedPosting[];
  /**
   * False when the connector stopped at its page cap: the postings are stored, but no job is
   * closed on this listing (the read-whole rule).
   */
  readonly complete: boolean;
  /**
   * T-822: postings the listing names but that could not be read. Each still counts as present,
   * so one that was live is not closed. Absent when there are none.
   */
  readonly quarantined?: readonly QuarantinedPosting[];
  /** T-821: the details this listing wants read; queued in the same transaction. Absent when none. */
  readonly details?: readonly DetailWant[];
  /** T-828: distinct postings the listing named, with those that could not be read or had no id. */
  readonly listed?: number;
}

/** Keeps a claimed board's lease alive while it is refreshed (T-950 §D3). */
export interface BoardGuard {
  /** Aborts when the lease can no longer be renewed: another worker may own the board. */
  readonly signal: AbortSignal;
  /** Stops renewing. Called when the refresh ends, whatever its outcome. */
  release(): void;
}

export interface BoardStore {
  /**
   * Claims up to `limit` due boards so no other worker refreshes them concurrently. T-823: boards
   * of the filter's hosts are left alone (a lane's fair turns between hosts).
   */
  claimDue(limit: number, filter?: ClaimFilter): Promise<readonly BoardRef[]>;
  record(board: BoardRef, outcome: RecordedOutcome): Promise<void>;
  /**
   * T-714 §4: externalId -> stored listing hash for the board's jobs, in one query. Without it
   * every posting is treated as new, so every detail is fetched.
   */
  listingHashes?(board: BoardRef): Promise<ReadonlyMap<string, string>>;
  /**
   * T-950 §D3: when present, a refresh does not call the sink. The store writes the postings and
   * records the outcome in one transaction fenced on the board's lease, so a lost lease writes
   * nothing. `write` is null for an outcome with no postings.
   */
  commit?(board: BoardRef, outcome: RecordedOutcome, write: RefreshWrite | null): Promise<void>;
  /** T-950: starts renewing the board's lease for the length of the refresh. */
  guard?(board: BoardRef): BoardGuard;
  /**
   * T-950: a deferred board gives its lease back. With `retryAtMs` (the host budget said when the
   * host is open again) the board comes due then and the host is held until then (§D4), so no
   * lane claims and releases the host's other boards in a loop. Reason `waiting` (T-823: the
   * refresh was abandoned in the host's line) sets the due time and holds nothing. Otherwise the
   * board is released unchanged.
   */
  release?(
    board: BoardRef,
    deferral?: {
      readonly retryAtMs: number;
      readonly reason: 'hourly_cap' | 'paused' | 'waiting';
    },
  ): Promise<void>;
}

export type { UnchangedPosting } from './posting-collect.js';

export interface JobSink {
  /**
   * Every record carries termsFlags; the sink stores them on the job row. `unchanged` postings
   * were listed too: the sink marks them seen in the same transaction, without touching content.
   * `listing.complete` is false only for a listing cut short at a page cap (T-950): the sink
   * stores it but closes nothing. `listing.quarantined` postings were listed but could not be read
   * (T-822): they count as present.
   */
  upsert(
    board: BoardRef,
    jobs: readonly JobRecord[],
    unchanged?: readonly UnchangedPosting[],
    listing?: {
      readonly complete: boolean;
      readonly quarantined?: readonly QuarantinedPosting[];
      readonly details?: readonly DetailWant[];
    },
  ): Promise<void>;
}

export interface TickDeps {
  readonly store: BoardStore;
  readonly registry: ConnectorRegistry;
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
  readonly sink: JobSink;
  readonly signal?: AbortSignal;
  /**
   * T-823: when this refresh's deadline runs out, on the limiter's clock. A host that only opens
   * after it is not waited for: the board is deferred to that time instead of failing.
   */
  readonly deadlineAtMs?: number | undefined;
  /** T-714: when set, a tick checks the shared budget answers before it claims any board. */
  readonly shared?: Pick<SharedHostLimiter, 'ready'>;
  /** Jitter source for the next due time, [0, 1). Tests pin it. */
  readonly random?: () => number;
  /**
   * T-822: says whether an employer's host answers on https, to repair an `http` careers link.
   * Default: one request per host and refresh through the crawl client. Tests pin it.
   */
  readonly linkProbe?: LinkProbe;
}

export interface TickSummary {
  readonly boards: number;
  readonly ok: number;
  readonly notModified: number;
  readonly failed: number;
  readonly unsupported: number;
  readonly deferred: number;
  /** T-950 §D5: boards a bot check or a robots.txt refusal paused. */
  readonly paused: number;
  readonly jobs: number;
  /** True when the shared budget did not answer: nothing was claimed or fetched (fail closed). */
  readonly budgetUnavailable: boolean;
}

/** The stored error of a board whose listing is mostly unreadable (T-822). */
export const SHAPE_CHANGED = 'ConnectorError:shape_changed';

/**
 * T-829: the stored errors that mean the hiring system said the board does not exist: a 404 or 410,
 * or the connector's own reading of one (an unknown company or account). Nothing else counts: a
 * refusal, a DNS failure, a timeout and a 5xx say nothing about the board itself.
 */
const NOT_FOUND_ERRORS: ReadonlySet<string> = new Set([
  'ConnectorError:http_404',
  'ConnectorError:http_410',
  'ConnectorError:unknown_company',
]);
export function isBoardNotFound(error: string): boolean {
  return NOT_FOUND_ERRORS.has(error);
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
  const guard = deps.store.guard?.(board);
  try {
    const signal =
      guard === undefined
        ? deps.signal
        : deps.signal === undefined
          ? guard.signal
          : AbortSignal.any([deps.signal, guard.signal]);
    const { deadlineAtMs, fetcher } = deps;
    const timed: TickDeps =
      deadlineAtMs === undefined
        ? deps
        : { ...deps, fetcher: (req, sig) => fetcher({ ...req, deadlineAtMs }, sig) };
    return await refreshListed(timed, board, signal);
  } finally {
    guard?.release();
  }
}

async function refreshListed(
  deps: TickDeps,
  board: BoardRef,
  signal: AbortSignal | undefined,
): Promise<BoardOutcome> {
  const connector = deps.registry.forAts(board.ats);
  if (!connector) return { status: 'unsupported' };
  const client = discoveryClient(deps.fetcher, connector.mode, deps.robots, deps.deadlineAtMs);
  const cadence = (change: ListingChange): Cadence => {
    const intervalS = nextInterval(board.refreshIntervalS ?? MIN_INTERVAL_S, change, {
      hasDemand: board.hasDemand === true,
    });
    return { intervalS, dueInS: dueInSeconds(intervalS, deps.random) };
  };
  const sweepBucket = board.sweepBucket ?? null;
  const sweeping = connector.detail !== undefined && sweepBucket !== null;
  // A sweep, and a pending closure (T-706), need the listing itself: no validators, no skip.
  const fullListing = sweeping || board.closurePending === true;
  try {
    const listed = await connector.list(
      fullListing ? { ...board, etag: null, lastModified: null } : board,
      client,
      signal,
    );
    if (listed.notModified) return { status: 'not_modified', next: cadence('unchanged') };
    const hashed = listed.postings.map((posting) => ({ posting, hash: postingHash(posting) }));
    const rejected = listed.rejected ?? [];
    const boardHash = listingHash([
      ...hashed.map(({ posting, hash }) => ({ externalId: posting.externalId, hash })),
      ...rejected.map((r) => ({ externalId: r.externalId ?? '', hash: `rejected:${r.hash}` })),
    ]);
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
      connector.detail !== undefined && deps.store.listingHashes !== undefined
        ? await deps.store.listingHashes(board)
        : new Map();
    const got = await collectPostings(
      connector,
      client,
      board,
      { hashed, rejected },
      {
        known,
        sweepBucket: sweeping ? sweepBucket : null,
        probe:
          deps.linkProbe ??
          createLinkProbe(discoveryClient(deps.fetcher, 'crawl', deps.robots, deps.deadlineAtMs)),
        signal,
      },
    );
    // T-822: one bad posting never fails a board, but a listing that is mostly unreadable means
    // the hiring system changed its shape: fail, store nothing and close nothing.
    if (shapeChanged(got.bad, hashed.length + rejected.length)) {
      return { status: 'failed', error: SHAPE_CHANGED, reason: 'shape_changed' };
    }
    const { jobs, unchanged, quarantined } = got;
    // An entry without a readable id may be any job of the board: the listing closes nothing.
    const complete = listed.complete !== false && rejected.every((r) => r.externalId !== undefined);
    const aside = {
      ...(quarantined.length === 0 ? {} : { quarantined }),
      ...(got.wants.length === 0 ? {} : { details: got.wants }),
    };
    const named = new Set(hashed.map(({ posting }) => posting.externalId));
    for (const r of rejected) if (r.externalId !== undefined) named.add(r.externalId);
    const listedCount = named.size + rejected.filter((r) => r.externalId === undefined).length;
    const write: RefreshWrite = { jobs, unchanged, complete, listed: listedCount, ...aside };
    if (deps.store.commit === undefined) {
      if (complete && quarantined.length === 0 && got.wants.length === 0)
        await deps.sink.upsert(board, jobs, unchanged);
      else await deps.sink.upsert(board, jobs, unchanged, { complete, ...aside });
    }
    return {
      status: 'ok',
      etag: listed.etag ?? null,
      lastModified: listed.lastModified ?? null,
      listingHash: boardHash,
      changed,
      jobs: jobs.length,
      unchanged: unchanged.length,
      details: got.details,
      ...changedPart(got.wants),
      swept: sweeping,
      ...(got.bad === 0 ? {} : { quarantined: got.bad }),
      ...(got.repaired === 0 ? {} : { repaired: got.repaired, repairs: got.repairs }),
      next: cadence(changed ? 'changed' : 'unchanged'),
      ...(deps.store.commit === undefined ? {} : { write }),
    };
  } catch (err) {
    if (err instanceof HostBudgetExhausted) {
      return { status: 'deferred', reason: err.reason, retryAtMs: err.retryAtMs };
    }
    if (err instanceof CrawlChallengeError) {
      return {
        status: 'paused',
        reason: 'bot_check',
        hostWide: laneOf(board.ats) !== 'ats_feed',
      };
    }
    if (err instanceof RobotsDisallowed) {
      return { status: 'paused', reason: 'robots_disallowed', hostWide: err.path === '/' };
    }
    if (err instanceof HostBudgetUnavailable) {
      return { status: 'deferred', reason: 'budget_unavailable' };
    }
    return { status: 'failed', error: describe(err), reason: crawlFailReason(err) };
  }
}

const EMPTY_SUMMARY: TickSummary = {
  boards: 0,
  ok: 0,
  notModified: 0,
  failed: 0,
  unsupported: 0,
  deferred: 0,
  paused: 0,
  jobs: 0,
  budgetUnavailable: false,
};

/**
 * Refreshes one claimed board and settles it with the store: a commit (or a record), or, for a
 * deferral, a release that gives the lease back. The tick runs it for every board it claimed, and a
 * lane slot (T-950 §D2) runs it for the one board it claimed.
 */
export async function settleBoard(deps: TickDeps, board: BoardRef): Promise<BoardOutcome> {
  const outcome = await refreshBoard(deps, board);
  if (outcome.status === 'deferred') {
    const { retryAtMs, reason } = outcome;
    await deps.store.release?.(
      board,
      retryAtMs === undefined || reason === 'budget_unavailable'
        ? undefined
        : { retryAtMs, reason },
    );
  } else if (deps.store.commit !== undefined) {
    await deps.store.commit(
      board,
      outcome,
      outcome.status === 'ok' ? (outcome.write ?? null) : null,
    );
  } else {
    await deps.store.record(board, outcome);
  }
  return outcome;
}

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
  const outcomes = await Promise.all(boards.map((board) => settleBoard(deps, board)));
  const count = (s: BoardOutcome['status']) => outcomes.filter((o) => o.status === s).length;
  return {
    boards: boards.length,
    ok: count('ok'),
    notModified: count('not_modified'),
    failed: count('failed'),
    unsupported: count('unsupported'),
    deferred: count('deferred'),
    paused: count('paused'),
    budgetUnavailable: outcomes.some(
      (o) => o.status === 'deferred' && o.reason === 'budget_unavailable',
    ),
    jobs: outcomes.reduce((n, o) => n + (o.status === 'ok' ? o.jobs : 0), 0),
  };
}

function changedPart(wants: readonly DetailWant[]): { changedDetails?: number } {
  const n = wants.filter((w) => w.reason === 'changed').length;
  return n === 0 ? {} : { changedDetails: n };
}
