/**
 * The crawl role's wiring (T-950 §D2): the lane loops and nothing else. It claims no outbox topic,
 * registers no workflow and runs no scheduled job, so a crawler compromise reaches only the
 * crawl's own tables and the shared host budget.
 */
import { isLocalEnv } from '@autopilot/config';
import type { DetailBacklog } from '@autopilot/db';
import { CRAWL_LANES, type CrawlLane } from '@autopilot/sources';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';
import { randomUUID } from 'node:crypto';
import { runLanes, type LaneEvent } from '../discovery/lane-loop.js';
import { WorkerCompositionError, type WorkerCtx } from './boot-context.js';
import { discoveryParts } from './boot-discovery.js';
import type { WorkerWiring } from './compose.js';

/** T-822: what a refresh set aside or repaired, per hiring system (`vendor`); the shape alarm reads it. */
function logPostings(
  ctx: WorkerCtx,
  e: Extract<LaneEvent, { kind: 'shape_failed' | 'postings' }>,
): void {
  const fields = { lane: e.lane, vendor: e.ats };
  if (e.kind === 'shape_failed') {
    ctx.log.warn('crawl board shape failed', {
      event: METRIC_EVENTS.crawlBoardShapeFailed,
      ...fields,
    });
    return;
  }
  if (e.quarantined > 0)
    ctx.log.info('crawl postings set aside', {
      event: METRIC_EVENTS.crawlPostingsSetAside,
      ...fields,
      count: e.quarantined,
    });
  if (e.repaired > 0)
    ctx.log.info('crawl postings repaired', {
      event: METRIC_EVENTS.crawlPostingsRepaired,
      ...fields,
      count: e.repaired,
    });
}

/** T-821 D9: one sample of the detail queue as `crawl.detail.*` gauge lines. */
function logDetailBacklog(ctx: WorkerCtx, b: DetailBacklog): void {
  const { lane } = b;
  ctx.log.info('crawl details waiting', {
    event: METRIC_EVENTS.crawlDetailWaiting,
    lane,
    count: b.waiting,
  });
  ctx.log.info('crawl oldest wanted detail', {
    event: METRIC_EVENTS.crawlDetailOldestWantedAge,
    lane,
    ageSeconds: b.oldestWantedAgeS,
  });
  ctx.log.info('crawl oldest new detail', {
    event: METRIC_EVENTS.crawlDetailOldestNewAge,
    lane,
    ageSeconds: b.oldestNewAgeS,
  });
  ctx.log.info('crawl oldest sweep detail', {
    event: METRIC_EVENTS.crawlDetailOldestSweepAge,
    lane,
    ageSeconds: b.oldestSweepAgeS,
  });
}

/** T-821 D9: one detail batch as `crawl.detail.*` counters, by lane and hiring system. */
function logDetailBatch(ctx: WorkerCtx, e: Extract<LaneEvent, { kind: 'detail' }>): void {
  const fields = { lane: e.lane, vendor: e.batch.ats };
  const b = e.batch;
  if (b.read > 0)
    ctx.log.info('crawl details read', {
      event: METRIC_EVENTS.crawlDetailRead,
      ...fields,
      count: b.read,
    });
  if (b.superseded > 0)
    ctx.log.info('crawl details superseded', {
      event: METRIC_EVENTS.crawlDetailSuperseded,
      ...fields,
      count: b.superseded,
    });
  if (b.gaveUp > 0)
    ctx.log.warn('crawl details given up', {
      event: METRIC_EVENTS.crawlDetailGaveUp,
      ...fields,
      count: b.gaveUp,
    });
  if (b.gone > 0)
    ctx.log.info('crawl details gone', {
      event: METRIC_EVENTS.crawlDetailGone,
      ...fields,
      count: b.gone,
    });
  if (b.stop === 'deferred')
    ctx.log.info('crawl details deferred', { event: METRIC_EVENTS.crawlDetailDeferred, ...fields });
}

type DetailEvent = Extract<
  LaneEvent,
  { kind: 'detail' | 'detail_backlog' | 'blocked_changed' | 'detail_promoted' }
>;

function logDetail(ctx: WorkerCtx, e: DetailEvent): void {
  if (e.kind === 'detail') logDetailBatch(ctx, e);
  else if (e.kind === 'detail_backlog') logDetailBacklog(ctx, e.backlog);
  else if (e.kind === 'detail_promoted')
    ctx.log.info('crawl details moved to the front', { count: e.count });
  else
    ctx.log.info('crawl forms held by a changed listing', {
      event: METRIC_EVENTS.crawlDetailBlockedChanged,
      lane: e.lane,
      vendor: e.ats,
      count: e.count,
    });
}

function logCompanyPages(ctx: WorkerCtx, e: LaneEvent): void {
  if (e.kind === 'company_pages') {
    if (e.failed) ctx.log.warn('company pages check failed');
    else ctx.log.info('company pages checked', { count: e.checked });
  } else if (e.kind === 'board_confirmation') {
    if (e.failed) ctx.log.warn('board confirmation pass failed');
    else ctx.log.info('board confirmation changed boards', { count: e.changed });
  }
}

/** The lane's counters as log lines (`crawl.lane.*`); the alarms and scaling in part 4 read them. */
function laneLogger(ctx: WorkerCtx): (event: LaneEvent) => void {
  return (e) => {
    switch (e.kind) {
      case 'refresh':
        ctx.log.info('crawl lane refresh', {
          event: METRIC_EVENTS.crawlLaneRefreshes,
          lane: e.lane,
          outcome: e.outcome,
          durationMs: e.ms,
        });
        return;
      case 'timeout':
        ctx.log.warn('crawl lane timeout', {
          event: METRIC_EVENTS.crawlLaneTimeouts,
          lane: e.lane,
        });
        return;
      case 'shape_failed':
      case 'postings':
        logPostings(ctx, e);
        return;
      case 'lease_lost':
        ctx.log.warn('crawl lane lease lost', {
          event: METRIC_EVENTS.crawlLaneLeaseLost,
          lane: e.lane,
        });
        return;
      case 'company_pages':
      case 'board_confirmation':
        logCompanyPages(ctx, e);
        return;
      case 'backlog':
        ctx.log.info('crawl lane backlog', {
          event: METRIC_EVENTS.crawlLaneDueBacklog,
          lane: e.backlog.lane,
          count: e.backlog.due,
        });
        ctx.log.info('crawl lane oldest due', {
          event: METRIC_EVENTS.crawlLaneOldestDueAge,
          lane: e.backlog.lane,
          ageSeconds: e.backlog.oldestDueAgeS,
        });
        return;
      case 'gauge_error':
        // Never the error text (it may carry SQL); the next sample retries.
        ctx.log.warn('crawl lane gauge failed', { event: METRIC_EVENTS.crawlLaneGaugeFailed });
        return;
      case 'paused_host':
        // The most paused boards on one host (0 with none): the ticket alarm reads the maximum.
        ctx.log.info('crawl paused boards per host', {
          event: METRIC_EVENTS.crawlPausedPerHost,
          count: e.host?.paused ?? 0,
          ...(e.host === null ? {} : { host: e.host.hostKey }),
        });
        return;
      default:
        logDetail(ctx, e);
    }
  };
}

export function buildCrawlRole(ctx: WorkerCtx): Pick<WorkerWiring, 'data' | 'crawl'> {
  const parts = discoveryParts(ctx, ['crawl.lanes']);
  // A crawl service with no shared budget would crawl on a per-process one (AB-04): refuse to boot.
  if (parts === undefined) {
    // Dev and test without a crawl store or fixture network: the process idles, and boot says so.
    if (!isLocalEnv(ctx.cfg.ENV))
      throw new WorkerCompositionError(
        'the crawl role needs the crawl store and an https WEB_ORIGIN',
      );
    return { data: ctx.data };
  }
  const worker = `crawl:${randomUUID()}`;
  const runtimes = new Map<CrawlLane, ReturnType<typeof parts.makeRuntime>>();
  const runtimeFor = (lane: CrawlLane) => {
    const have = runtimes.get(lane);
    if (have !== undefined) return have;
    const made = parts.makeRuntime({ timeoutMs: CRAWL_LANES[lane].requestTimeoutSeconds * 1000 });
    runtimes.set(lane, made);
    return made;
  };
  return {
    data: ctx.data,
    crawl: {
      run: (signal) =>
        runLanes({
          data: ctx.data,
          registry: parts.registry,
          runtimeFor,
          worker,
          signal,
          onEvent: laneLogger(ctx),
          // A dev or test stack that scales the schedule's time down polls as often (T-728 D7).
          ...(ctx.cfg.SCHEDULE_SCALE === undefined
            ? {}
            : { idleMaxMs: Math.max(250, Math.floor(30_000 / ctx.cfg.SCHEDULE_SCALE)) }),
          onLeaseLost: parts.onLeaseLost,
          onPauseEvent: parts.onPauseEvent,
          ...(ctx.data.listenCrawlDue === undefined
            ? {}
            : {
                listen: (wake) =>
                  ctx.data.listenCrawlDue?.({ onReady: wake }) ?? Promise.resolve(undefined),
              }),
        }),
    },
  };
}
