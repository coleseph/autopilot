/**
 * Discovery scheduler (T-301). One tick claims the boards that are due, refreshes
 * each through its connector (conditional request with the stored ETag), hands
 * the normalized jobs to a sink, and records the outcome so failing boards back
 * off. Network work happens outside any database transaction: the store claims
 * in one transaction and records in another.
 */
import type { Fetcher } from './fetcher.js';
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

export type BoardOutcome =
  | { readonly status: 'ok'; readonly etag: string | null; readonly jobs: number }
  | { readonly status: 'not_modified' }
  | { readonly status: 'unsupported' }
  | { readonly status: 'failed'; readonly error: string };

export interface BoardStore {
  /** Claims up to `limit` due boards so no other worker refreshes them concurrently. */
  claimDue(limit: number): Promise<readonly BoardRef[]>;
  record(board: BoardRef, outcome: BoardOutcome): Promise<void>;
}

export interface JobSink {
  /** Every record carries termsFlags; the sink stores them on the job row. */
  upsert(board: BoardRef, jobs: readonly JobRecord[]): Promise<void>;
}

export interface TickDeps {
  readonly store: BoardStore;
  readonly registry: ConnectorRegistry;
  readonly fetcher: Fetcher;
  readonly robots: RobotsCache;
  readonly sink: JobSink;
  readonly signal?: AbortSignal;
}

export interface TickSummary {
  readonly boards: number;
  readonly ok: number;
  readonly notModified: number;
  readonly failed: number;
  readonly unsupported: number;
  readonly jobs: number;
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
  try {
    const listed = await connector.list(board, client, deps.signal);
    if (listed.notModified) return { status: 'not_modified' };
    const jobs: JobRecord[] = [];
    for (const posting of listed.postings) {
      const full = connector.fetchDetail
        ? await connector.fetchDetail(posting, client, deps.signal)
        : posting;
      jobs.push(toJobRecord(connector, full, board));
    }
    await deps.sink.upsert(board, jobs);
    return { status: 'ok', etag: listed.etag ?? null, jobs: jobs.length };
  } catch (err) {
    return { status: 'failed', error: describe(err) };
  }
}

/** Runs one scheduler tick. Boards are refreshed concurrently; the host limiter paces them. */
export async function runDiscoveryTick(deps: TickDeps, limit = 50): Promise<TickSummary> {
  const boards = await deps.store.claimDue(limit);
  const outcomes = await Promise.all(
    boards.map(async (board) => {
      const outcome = await refreshBoard(deps, board);
      await deps.store.record(board, outcome);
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
    jobs: outcomes.reduce((n, o) => n + (o.status === 'ok' ? o.jobs : 0), 0),
  };
}
