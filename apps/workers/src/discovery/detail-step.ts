/**
 * T-821 D5, D6: one detail batch. A lane slot with no board to list claims up to ten waiting
 * postings of one board, reads each posting's detail through the lane's own fetch stack (the same
 * host limiter, shared budget, robots rules and bot-check detection as a list request), and
 * commits the batch in one transaction fenced on the rows' lease number.
 *
 * What ends a batch early, and what happens to the postings not yet read:
 * - the host's budget defers: they come due when the host opens, and the host is held (no failure);
 * - a bot check, CAPTCHA, login wall or robots.txt refusal: nothing is retried, the batch is given
 *   back and the board is paused (`refuseDetailBatch`);
 * - the network, a 5xx or a timeout: they back off, from a minute up to six hours;
 * - the lease could not be renewed, or the deadline passed: they are given back as they were.
 * What was read before that is committed.
 */
import {
  claimDetailBatch,
  commitDetailBatch,
  holdHost,
  refuseDetailBatch,
  renewDetailLease,
  type DataAccess,
  type DetailBatch,
  type DetailCommitSummary,
  type DetailItem,
  type DetailResult,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import {
  CrawlChallengeError,
  discoveryClient,
  HostBudgetExhausted,
  laneOf,
  readPostingDetail,
  RobotsDisallowed,
  type ConnectorRegistry,
  type CrawlLane,
  type DiscoveryClient,
  type DiscoveryRuntime,
  type SourceConnector,
} from '@autopilot/sources';
import { formSchemaOf, formSchemaSignature, sys, type LeaseTimers } from './tick.js';

export interface DetailStepOptions {
  readonly data: DataAccess;
  readonly registry: ConnectorRegistry;
  readonly runtime: DiscoveryRuntime;
  readonly lane: CrawlLane;
  /** Holder id of this slot's leases. */
  readonly worker: string;
  readonly leaseSeconds: number;
  readonly limit: number;
  readonly now: () => Date;
  readonly timers: LeaseTimers;
  /** Hosts at their share of this worker's slots (T-823). */
  readonly skipHosts?: readonly string[];
  /** The batch's deadline (T-823): a host that only opens later defers instead of waiting. */
  readonly deadlineAtMs?: number;
  readonly signal?: AbortSignal;
}

/** Why a batch stopped before its last posting. */
type DetailStop = 'deferred' | 'refused' | 'transit' | 'aborted';

export interface DetailStepResult extends DetailCommitSummary {
  readonly ats: string;
  readonly hostKey: string;
  readonly claimed: number;
  /** Postings whose pay could not be believed and was dropped (T-822's rule). */
  readonly payDropped: number;
  readonly stop: DetailStop | null;
  /** When the host's budget opens again, when it deferred this batch. */
  readonly retryAtMs?: number;
}

type Stop =
  | { readonly kind: 'deferred'; readonly err: HostBudgetExhausted }
  | {
      readonly kind: 'refused';
      readonly reason: 'bot_check' | 'robots_disallowed';
      hostWide: boolean;
    }
  | { readonly kind: 'transit' | 'aborted' };

function stopOf(err: unknown, batch: DetailBatch, signal: AbortSignal): Stop {
  if (err instanceof HostBudgetExhausted) return { kind: 'deferred', err };
  if (err instanceof CrawlChallengeError)
    return {
      kind: 'refused',
      reason: 'bot_check',
      hostWide: laneOf(batch.board.ats) !== 'ats_feed',
    };
  if (err instanceof RobotsDisallowed)
    return { kind: 'refused', reason: 'robots_disallowed', hostWide: err.path === '/' };
  return { kind: signal.aborted ? 'aborted' : 'transit' };
}

async function readOne(
  connector: SourceConnector | undefined,
  item: DetailItem,
  client: DiscoveryClient,
  signal: AbortSignal,
): Promise<{ result: DetailResult; payDropped: boolean }> {
  // A row for a connector that has no detail call (it was removed) can never be read.
  if (connector === undefined)
    return { result: { jobId: item.jobId, kind: 'unreadable' }, payDropped: false };
  const read = await readPostingDetail(connector, item.ref, client, signal);
  if (read.kind !== 'read')
    return { result: { jobId: item.jobId, kind: read.kind }, payDropped: false };
  const schema = read.form === undefined ? null : formSchemaOf({ formDetail: read.form });
  // The answer carried a form and no schema came out of it: the stored form would be the one of
  // an older listing, so this is not a read. It ends in `given_up`; the pay it stated is kept.
  if (read.form !== undefined && schema === null)
    return {
      result: { jobId: item.jobId, kind: 'unreadable', columns: read.columns },
      payDropped: read.payDropped,
    };
  return {
    result: {
      jobId: item.jobId,
      kind: 'read',
      columns: read.columns,
      ...(schema === null
        ? {}
        : { form: { ats: schema.ats, signature: formSchemaSignature(schema), schema } }),
    },
    payDropped: read.payDropped,
  };
}

/** After a call failed in transit, the postings not yet asked wait this long: less than the failed one. */
const TRANSIT_PAUSE_MS = 30_000;

/**
 * The results for the postings a stopped batch did not read: the one that stopped it first. Only
 * that one is counted as failed in transit; the others come back after a short pause, so a posting
 * that fails every time never takes the rest of its board along.
 */
function leftover(items: readonly DetailItem[], stop: Stop, nowMs: number): DetailResult[] {
  return items.map((item, i) => {
    const base = { jobId: item.jobId, kind: 'release' as const };
    if (stop.kind === 'deferred') return { ...base, retryAt: new Date(stop.err.retryAtMs) };
    if (stop.kind !== 'transit') return base;
    return i === 0
      ? { ...base, failed: true }
      : { ...base, retryAt: new Date(nowMs + TRANSIT_PAUSE_MS) };
  });
}

/** Renews the rows' lease at a third of its length; a renewal that fails aborts the fetches. */
function guard(
  o: DetailStepOptions,
  batch: DetailBatch,
): { signal: AbortSignal; release(): Promise<void> } {
  const controller = new AbortController();
  const everyMs = Math.max(1000, Math.floor((o.leaseSeconds * 1000) / 3));
  let handle: unknown;
  let stopped = false;
  let renewing: Promise<void> = Promise.resolve();
  const arm = (): void => {
    handle = o.timers.setTimeout(() => {
      renewing = sys(o.data, 'renew detail lease', (tx) =>
        renewDetailLease(tx, batch.lease, o.leaseSeconds, o.now()),
      ).then(
        (ok) => {
          if (stopped) return;
          if (ok) arm();
          else controller.abort(new Error('detail lease lost'));
        },
        (err: unknown) => {
          if (!stopped) controller.abort(err);
        },
      );
    }, everyMs);
  };
  arm();
  const outer = (): void => {
    controller.abort(o.signal?.reason);
  };
  if (o.signal?.aborted === true) outer();
  else o.signal?.addEventListener('abort', outer, { once: true });
  return {
    signal: controller.signal,
    // Resolves once a renewal already on its way has ended, so the commit never runs beside it.
    release: () => {
      stopped = true;
      o.timers.clearTimeout(handle);
      o.signal?.removeEventListener('abort', outer);
      return renewing;
    },
  };
}

async function readBatch(
  o: DetailStepOptions,
  batch: DetailBatch,
  signal: AbortSignal,
): Promise<{ results: DetailResult[]; payDropped: number; stop: Stop | null }> {
  const found = o.registry.forAts(batch.board.ats);
  const connector = found?.detail === undefined ? undefined : found;
  const client = discoveryClient(
    o.runtime.fetcher,
    connector?.mode ?? 'api',
    o.runtime.robots,
    o.deadlineAtMs,
  );
  const results: DetailResult[] = [];
  let payDropped = 0;
  for (const [i, item] of batch.items.entries()) {
    try {
      if (signal.aborted) throw signal.reason;
      const one = await readOne(connector, item, client, signal);
      results.push(one.result);
      if (one.payDropped) payDropped += 1;
    } catch (err) {
      const stop = stopOf(err, batch, signal);
      results.push(...leftover(batch.items.slice(i), stop, o.now().getTime()));
      return { results, payDropped, stop };
    }
  }
  return { results, payDropped, stop: null };
}

/** Claims one batch: null when the lane has no detail to read now. One short transaction. */
export function claimDetails(
  o: Omit<DetailStepOptions, 'deadlineAtMs' | 'signal'>,
): Promise<DetailBatch | null> {
  return sys(o.data, 'claim posting details', (tx) =>
    claimDetailBatch(tx, {
      lane: o.lane,
      worker: o.worker,
      leaseSeconds: o.leaseSeconds,
      limit: o.limit,
      skipHosts: o.skipHosts,
      now: o.now(),
    }),
  );
}

/** Claims and runs one batch. Null when the lane has no detail to read now. */
export async function readDetailBatch(o: DetailStepOptions): Promise<DetailStepResult | null> {
  const batch = await claimDetails(o);
  return batch === null ? null : readClaimedBatch(o, batch);
}

/** Reads and commits a claimed batch. */
export async function readClaimedBatch(
  o: DetailStepOptions,
  batch: DetailBatch,
): Promise<DetailStepResult> {
  const g = guard(o, batch);
  let read: Awaited<ReturnType<typeof readBatch>>;
  try {
    read = await readBatch(o, batch, g.signal);
  } finally {
    await g.release();
  }
  const { stop } = read;
  const summary = await sys(o.data, 'store posting details', async (tx) => {
    const done = await commitDetailBatch(
      tx,
      batch.lease,
      read.results,
      o.now(),
      currentOrigin().traceId,
    );
    if (stop?.kind === 'refused')
      await refuseDetailBatch(
        tx,
        batch.lease,
        { reason: stop.reason, hostWide: stop.hostWide, trace: currentOrigin().traceId },
        o.now(),
      );
    // A deferral holds the host exactly as a deferred board does (T-950 §D4); an abandoned wait
    // in the host's line says nothing about the host (T-823).
    if (stop?.kind === 'deferred' && stop.err.reason !== 'waiting')
      await holdHost(tx, {
        hostKey: batch.board.hostKey,
        until: new Date(stop.err.retryAtMs),
        reason: stop.err.reason === 'paused' ? 'budget_paused' : 'hourly_cap',
        setBy: o.worker,
        now: o.now(),
      });
    return done;
  });
  return {
    ...summary,
    ats: batch.board.ats,
    hostKey: batch.board.hostKey,
    claimed: batch.items.length,
    payDropped: read.payDropped,
    stop: stop?.kind ?? null,
    ...(stop?.kind === 'deferred' ? { retryAtMs: stop.err.retryAtMs } : {}),
  };
}
