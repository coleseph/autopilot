/**
 * Discovery tick for the workers app (T-301): claims due boards from the database,
 * refreshes them through @autopilot/sources outside any transaction, stores the
 * jobs with their terms flags, and records each board's outcome.
 */
import { GreenhouseJobSchema, greenhouseApiToSchema } from '@autopilot/ats-adapters';
import type { FormSchema } from '@autopilot/ats-core';
import {
  claimLeasedBoards,
  clearBoardListed,
  ensureFeedBoards,
  ensureJobSources,
  LeaseLost,
  loadListingHashes,
  markPostingsSeen,
  reconcileBoardListing,
  refreshRolesAfterListing,
  recordLeasedBoardCheck,
  recordPostingFormSchema,
  renewBoardLease,
  withBoardLease,
  type BoardCheck,
  type BoardLease,
  type DataAccess,
  countElsewhere,
  NO_STATS,
  recordBoardRun,
  type DiscoveredJob,
  type RunStats,
  type Tx,
} from '@autopilot/db';
import {
  feedAtsOff,
  feedBoardsIn,
  hostKeyOf,
  laneOf,
  isBoardNotFound,
  runDiscoveryTick,
  type BoardGuard,
  type BoardRef,
  type BoardStore,
  type ConnectorRegistry,
  type DiscoveryRuntime,
  type JobRecord,
  type JobSink,
  type RecordedOutcome,
  type RefreshWrite,
  type TickSummary,
  type UnchangedPosting,
} from '@autopilot/sources';
import { createHash, randomUUID } from 'node:crypto';
import { retryDeadlock } from './deadlock.js';
import { detailsPart, queueListedDetails, storeListedJobs } from './detail-queue.js';
import { listedPostings } from './listed-postings.js';
import { ledgerKind } from './run-ledger.js';
import { listingPart, writeQuarantine } from './quarantine.js';
import { releaseWithDeferral } from './release.js';

import { currentOrigin, NoActiveSpanError, withSystemTrace } from '@autopilot/observability';

/**
 * A system query under the work's own trace. A lane's claim, renewal and release run outside any
 * board's trace (and the scheduled passes run inside one), so with no origin in scope it opens one.
 * `fn` only touches the database: it runs again when the transaction met a deadlock.
 */
export function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let trace: ReturnType<typeof currentOrigin>;
  try {
    trace = currentOrigin();
  } catch (err) {
    if (!(err instanceof NoActiveSpanError)) throw err;
    return withSystemTrace('crawl_lane', (own) =>
      retryDeadlock(() => data.withSystemTx({ scope: 'discovery', reason, trace: own }, fn)),
    );
  }
  return retryDeadlock(() => data.withSystemTx({ scope: 'discovery', reason, trace }, fn));
}

/** How long a claimed board's lease lasts unless renewed (one lane, the existing tick). */
export const DISCOVERY_LEASE_SECONDS = 300;

/** Timers the lease renewal runs on; tests pass a manual pair so nothing sleeps. */
export interface LeaseTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const REAL_TIMERS: LeaseTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

export interface BoardStoreOptions {
  /** Holder id stamped on each lease; one per process by default. */
  readonly worker?: string;
  readonly leaseSeconds?: number;
  /** Only boards of this lane (T-950 §D1); every lane when absent. */
  readonly lane?: string;
  /** The injected clock: null or absent reads the database's `now()` once per statement. */
  readonly now?: () => Date | null;
  readonly timers?: LeaseTimers;
  /** Called when a refresh found its lease lost and wrote nothing (`crawl.lease_lost`). */
  readonly onLeaseLost?: (lease: BoardLease) => void;
  /** Called after a pause or a resume was recorded (`crawl.paused`, `crawl.resumed`; T-950 §D5). */
  readonly onPauseEvent?: (event: PauseEvent) => void;
}

/** A pause or a resume the store recorded, for the `crawl.paused{lane,reason}` counters. */
export type PauseEvent =
  | {
      readonly kind: 'paused';
      readonly lane: string;
      readonly reason: 'robots_disallowed' | 'bot_check';
      readonly hostWide: boolean;
    }
  | { readonly kind: 'resumed'; readonly lane: string };

const PROCESS_WORKER = `discovery:${randomUUID()}`;

/**
 * T-950 §D3: the crawl's board store. Every claim is a numbered lease, every refresh is one
 * transaction that begins by checking it (`withBoardLease`), and the postings, the closure pass and
 * the board's own record land together or not at all.
 */
export function dbBoardStore(
  data: DataAccess,
  sourceIds: ReadonlyMap<string, string>,
  options: BoardStoreOptions = {},
): BoardStore {
  const worker = options.worker ?? PROCESS_WORKER;
  const leaseSeconds = options.leaseSeconds ?? DISCOVERY_LEASE_SECONDS;
  const now = options.now ?? (() => null);
  const leases = new WeakMap<BoardRef, BoardLease>();
  const leaseOf = (board: BoardRef): BoardLease => {
    const lease = leases.get(board);
    if (lease === undefined) throw new Error('board was not claimed by this store');
    return lease;
  };
  const commit = (
    board: BoardRef,
    outcome: RecordedOutcome,
    write: RefreshWrite | null,
  ): Promise<void> =>
    commitBoard({ data, sourceIds, options, now: now() }, leaseOf(board), board, outcome, write);
  return {
    claimDue: async (limit, filter) => {
      const claimed = await sys(data, 'claim due boards', (tx) =>
        claimLeasedBoards(tx, {
          worker,
          limit,
          leaseSeconds,
          lane: options.lane,
          now: now(),
          skipHosts: filter?.skipHosts,
        }),
      );
      return claimed.map(({ lease, ...board }) => {
        leases.set(board, lease);
        return board;
      });
    },
    record: (board, outcome) => commit(board, outcome, null),
    commit,
    listingHashes: (board) =>
      sys(data, 'load listing hashes', (tx) => loadListingHashes(tx, board.id)),
    release: (board, deferral) =>
      sys(data, 'release board lease', (tx) =>
        releaseWithDeferral(
          tx,
          leaseOf(board),
          { host: hostKeyOf(board), worker, now: now() },
          deferral,
        ),
      ),
    guard: (board) =>
      leaseGuard(data, leaseOf(board), {
        leaseSeconds,
        now,
        timers: options.timers ?? REAL_TIMERS,
      }),
  };
}

/** One board's refresh as one fenced transaction; a lost lease writes nothing (T-950 §D3). */
async function commitBoard(
  ctx: {
    data: DataAccess;
    sourceIds: ReadonlyMap<string, string>;
    options: BoardStoreOptions;
    now: Date | null;
  },
  lease: BoardLease,
  board: BoardRef,
  outcome: RecordedOutcome,
  write: RefreshWrite | null,
): Promise<void> {
  try {
    await retryDeadlock(() =>
      withBoardLease(
        ctx.data,
        lease,
        { reason: 'refresh board', trace: currentOrigin() },
        async (tx) => {
          // Everything a listing causes stays inside this transaction (T-950 §D3).
          const stats =
            write === null ? NO_STATS : await writeListing(tx, board.id, ctx.sourceIds, write);
          const trace = currentOrigin().traceId;
          await recordLeasedBoardCheck(tx, lease, toBoardCheck(outcome, stats), ctx.now, trace);
          // T-828 D2: after the lease check, so a run that lost its lease leaves no row.
          const kind = ledgerKind(outcome);
          if (kind !== null) {
            await recordBoardRun(tx, {
              boardId: board.id,
              leaseSeq: lease.seq,
              ats: board.ats,
              traceId: trace,
              ...kind,
              stats,
            });
          }
        },
      ),
    );
  } catch (err) {
    if (!(err instanceof LeaseLost)) throw err;
    ctx.options.onLeaseLost?.(lease);
    return;
  }
  announcePause(ctx.options, board, outcome);
}

/** Tells the pause counters what a committed outcome did to the board. */
function announcePause(
  options: BoardStoreOptions,
  board: BoardRef,
  outcome: RecordedOutcome,
): void {
  const lane = laneOf(board.ats);
  if (outcome.status === 'paused') {
    options.onPauseEvent?.({
      kind: 'paused',
      lane,
      reason: outcome.reason,
      hostWide: outcome.hostWide,
    });
  } else if (
    board.reviewing === true &&
    (outcome.status === 'ok' || outcome.status === 'not_modified')
  ) {
    options.onPauseEvent?.({ kind: 'resumed', lane });
  }
}

/**
 * Renews the lease at a third of its length while the board is refreshed. A renewal that fails, or
 * that finds the lease taken, aborts the refresh's fetches (the board may be another worker's now),
 * and the fenced commit then writes nothing.
 */
function leaseGuard(
  data: DataAccess,
  lease: BoardLease,
  cfg: { leaseSeconds: number; now: () => Date | null; timers: LeaseTimers },
): BoardGuard {
  const controller = new AbortController();
  const everyMs = Math.max(1000, Math.floor((cfg.leaseSeconds * 1000) / 3));
  let handle: unknown;
  let stopped = false;
  const renew = async (): Promise<void> => {
    const ok = await sys(data, 'renew board lease', (tx) =>
      renewBoardLease(tx, lease, cfg.leaseSeconds, cfg.now()),
    );
    if (stopped) return;
    if (!ok) controller.abort(new LeaseLost(lease));
    else arm();
  };
  const arm = (): void => {
    handle = cfg.timers.setTimeout(() => {
      renew().catch((err: unknown) => {
        // A renewal that cannot be confirmed stops the refresh rather than risk a stale write.
        if (!stopped) controller.abort(err);
      });
    }, everyMs);
  };
  arm();
  return {
    signal: controller.signal,
    release: () => {
      stopped = true;
      cfg.timers.clearTimeout(handle);
    },
  };
}

function toBoardCheck(outcome: RecordedOutcome, stats: RunStats): BoardCheck {
  switch (outcome.status) {
    case 'ok':
      return {
        status: 'ok',
        etag: outcome.etag,
        lastModified: outcome.lastModified,
        listingHash: outcome.listingHash,
        changed: outcome.changed,
        swept: outcome.swept,
        next: outcome.next,
        listing: {
          listed: stats.listed,
          elsewhere: stats.elsewhere,
          complete: stats.complete,
          markedMissing: stats.markedMissing,
        },
      };
    case 'not_modified':
      return {
        status: 'not_modified',
        next: outcome.next,
        ...(outcome.etag === undefined ? {} : { etag: outcome.etag }),
        ...(outcome.lastModified === undefined ? {} : { lastModified: outcome.lastModified }),
      };
    case 'paused':
      return { status: 'paused', reason: outcome.reason, hostWide: outcome.hostWide };
    case 'unsupported':
      return { status: 'unsupported' };
    // T-829: a 404 or 410 counts towards retiring the board; any other failure is just a failure.
    case 'failed':
      return isBoardNotFound(outcome.error)
        ? { status: 'gone' }
        : { status: 'failed', reason: outcome.reason ?? 'unexpected' };
  }
}

/** The stored subset of a job record (applyUrl is checked by T-307 before it is kept). */
function toDiscovered(j: JobRecord): DiscoveredJob {
  return {
    externalId: j.externalId,
    canonicalUrl: j.canonicalUrl,
    title: j.title,
    location: j.location,
    remoteType: j.remoteType,
    compMin: j.compMin,
    compMax: j.compMax,
    compCurrency: j.compCurrency,
    descriptionText: j.descriptionText,
    postedAt: j.postedAt,
    termsFlags: j.termsFlags,
    listingHash: j.listingHash,
  };
}

/**
 * The fill engine's form schema for a listed posting (T-408 §5). Only the ATS adapter converts a
 * vendor payload, so the schema the worker stores is the one the extension's page and the API's
 * fill plan agree on. A payload that does not parse is skipped: the job then has no schema, as
 * before, and answer prep reports `no_schema`.
 */
const FORM_CONVERTERS: Readonly<Record<string, (json: unknown) => FormSchema | null>> = {
  greenhouse: (json) => {
    const parsed = GreenhouseJobSchema.safeParse(json);
    if (!parsed.success) return null;
    try {
      return greenhouseApiToSchema(parsed.data);
    } catch {
      return null;
    }
  },
};

export function formSchemaOf(job: Partial<JobRecord>): FormSchema | null {
  const d = job.formDetail;
  if (d === undefined || !Object.hasOwn(FORM_CONVERTERS, d.ats)) return null;
  return FORM_CONVERTERS[d.ats]?.(d.json) ?? null;
}

/** Content address: the same form on many postings is one `form_schemas` row. */
export function formSchemaSignature(schema: FormSchema): string {
  return `api:${createHash('sha256').update(JSON.stringify(schema)).digest('hex')}`;
}

/**
 * The writes of one listing, in the caller's transaction (fenced on the lease by `commit`). A
 * listing cut short at a page cap is stored but closes nothing (T-950 read-whole).
 */
export async function writeListing(
  tx: Tx,
  boardId: string,
  sourceIds: ReadonlyMap<string, string>,
  write: RefreshWrite,
): Promise<RunStats> {
  const { jobs, unchanged } = write;
  const sourceId = (key: string): string => {
    const id = sourceIds.get(key);
    if (id === undefined) throw new Error(`source ${key} is not registered`);
    return id;
  };
  const seenBySource = new Map<string, UnchangedPosting[]>();
  for (const u of unchanged) {
    seenBySource.set(u.sourceKey, [...(seenBySource.get(u.sourceKey) ?? []), u]);
  }
  // T-826: a complete listing leaves one mark on the board, a cut one a mark on every posting.
  const whole =
    write.complete && jobs.length + unchanged.length + (write.quarantined?.length ?? 0) > 0;
  const touch = !write.complete;
  if (!whole) await clearBoardListed(tx, boardId);
  await storeListedJobs(tx, { boardId, sourceId, jobs, toDiscovered, touch });
  for (const j of jobs) {
    const schema = formSchemaOf(j);
    if (schema === null) continue;
    await recordPostingFormSchema(tx, {
      boardId,
      externalId: j.externalId,
      ats: schema.ats,
      signature: formSchemaSignature(schema),
      schema,
    });
  }
  // T-714 §4: postings listed again with the same list entry are only marked seen, in the
  // same transaction, so the closure check below sees the whole listing.
  for (const [key, seen] of seenBySource) {
    await markPostingsSeen(tx, { sourceId: sourceId(key), boardId, seen, touch });
  }
  // T-821: the details this listing wants are queued here, inside the fenced commit.
  const detailsQueued = await queueListedDetails(tx, { boardId, sourceId, write });
  await writeQuarantine(tx, { boardId, sourceId, write });
  // Closed detection (T-706): a job is closed only after two complete listings without it, six
  // hours apart, and a mass close (over max(5, half the board)) is held until a later listing confirms it. An empty list is
  // treated as an outage, not as "every job closed". Failed, blocked and not-modified listings
  // never reach this sink at all, and a listing cut short at a page cap closes nothing.
  const named = listedPostings(write, sourceId);
  const done = whole ? await reconcileBoardListing(tx, boardId, named) : null;
  const closed = done?.closedJobIds ?? [];
  // T-961 D4: in the same transaction, so a closed job leaves search within this crawl cycle.
  await refreshRolesAfterListing(tx, {
    boardId,
    closedJobIds: closed,
    traceId: currentOrigin().traceId,
  });
  return {
    listed: write.listed ?? jobs.length + unchanged.length + (write.quarantined?.length ?? 0),
    written: jobs.length,
    unchanged: unchanged.length,
    quarantined: write.quarantined?.length ?? 0,
    detailsQueued,
    markedMissing: done?.markedMissing ?? 0,
    closed: closed.length,
    held: done?.held ?? false,
    complete: write.complete,
    elsewhere: await countElsewhere(tx, boardId, named),
  };
}

/** The unfenced sink, for a store without leases. The crawl commits through `dbBoardStore`. */
export function dbJobSink(data: DataAccess, sourceIds: ReadonlyMap<string, string>): JobSink {
  return {
    upsert: (board, jobs, unchanged = [], listing) =>
      sys(data, 'store discovered jobs', async (tx) => {
        await writeListing(tx, board.id, sourceIds, {
          jobs,
          unchanged,
          ...listingPart(listing),
          ...detailsPart(listing),
        });
      }),
  };
}

/** Registers the connectors' sources and returns their ids by key. */
export function ensureSources(
  data: DataAccess,
  registry: ConnectorRegistry,
): Promise<Map<string, string>> {
  return sys(data, 'register sources', (tx) =>
    ensureJobSources(
      tx,
      registry
        .sources()
        .map((s) => ({ key: s.key, name: s.name, terms: s.terms, licenceNote: s.licenceNote })),
    ),
  );
}

/** T-951: each aggregator reader that is on runs from one board row of its own. */
export async function ensureFeedBoardRows(
  data: DataAccess,
  registry: ConnectorRegistry,
): Promise<void> {
  await sys(data, 'register feed boards', (tx) =>
    ensureFeedBoards(tx, feedBoardsIn(registry), feedAtsOff(registry)),
  );
}

/** Registers the connectors' sources and the feed boards of the aggregator readers, then runs one tick. */
export async function runDiscovery(
  data: DataAccess,
  registry: ConnectorRegistry,
  runtime: DiscoveryRuntime,
  limit = 50,
  options: BoardStoreOptions = {},
): Promise<TickSummary> {
  const sourceIds = await ensureSources(data, registry);
  await ensureFeedBoardRows(data, registry);
  return runDiscoveryTick(
    {
      store: dbBoardStore(data, sourceIds, options),
      registry,
      sink: dbJobSink(data, sourceIds),
      ...runtime,
    },
    limit,
  );
}
