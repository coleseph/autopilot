/**
 * The crawl's once-a-minute sample (T-950 part 4, T-821 D9): the lanes' backlog, the host with
 * the most paused boards, the detail queue, and the pass that moves wanted details to the front.
 *
 * A metrics query must never stop the lanes (a bad gauge query once ended every loop): an error is
 * reported as a `gauge_error` event and the next sample tries again.
 */
import {
  detailBacklog,
  laneBacklog,
  mostPausedHost,
  promoteWantedDetails,
  type DataAccess,
  type DetailBacklog,
  type LaneBacklog,
  type PausedHost,
  type Tx,
} from '@autopilot/db';
import { currentOrigin, withSystemTrace } from '@autopilot/observability';

export type GaugeEvent =
  | { readonly kind: 'backlog'; readonly backlog: LaneBacklog }
  | { readonly kind: 'paused_host'; readonly host: PausedHost | null }
  /** T-821: claimable details waiting in one lane, and how long the oldest have waited. */
  | { readonly kind: 'detail_backlog'; readonly backlog: DetailBacklog }
  /** T-821: details moved to the front because someone wants their posting. */
  | { readonly kind: 'detail_promoted'; readonly count: number }
  | { readonly kind: 'gauge_error' };

export interface GaugeOptions {
  readonly data: DataAccess;
  readonly onEvent?: (event: GaugeEvent) => void;
  /** How often the gauges are sampled; 0 turns them off. */
  readonly gaugeEveryMs?: number;
  readonly signal: AbortSignal;
}

interface GaugeClock {
  now(): Date;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
}

// The lanes run outside any request or job span, so each query opens its own system trace.
const read = <T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  withSystemTrace('crawl_lane', () =>
    data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn),
  );

async function sample(
  opts: GaugeOptions,
  now: Date,
  walk: { after: string | null },
): Promise<void> {
  const rows = await read(opts.data, 'lane backlog', (tx) => laneBacklog(tx, now));
  for (const backlog of rows) opts.onEvent?.({ kind: 'backlog', backlog });
  const host = await read(opts.data, 'paused hosts', (tx) => mostPausedHost(tx, now));
  opts.onEvent?.({ kind: 'paused_host', host });
  // One window of the queue a minute; `walk` remembers where this worker's pass stopped.
  const promoted = await read(opts.data, 'promote wanted details', (tx) =>
    promoteWantedDetails(tx, walk.after),
  );
  walk.after = promoted.next;
  if (promoted.moved > 0) opts.onEvent?.({ kind: 'detail_promoted', count: promoted.moved });
  const details = await read(opts.data, 'detail backlog', (tx) => detailBacklog(tx, now));
  for (const backlog of details) opts.onEvent?.({ kind: 'detail_backlog', backlog });
}

export async function gaugeLoop(opts: GaugeOptions, clock: GaugeClock): Promise<void> {
  const every = opts.gaugeEveryMs ?? 60_000;
  const walk: { after: string | null } = { after: null };
  while (!opts.signal.aborted) {
    try {
      await sample(opts, clock.now(), walk);
    } catch {
      opts.onEvent?.({ kind: 'gauge_error' });
    }
    await clock.sleep(every, opts.signal);
  }
}
