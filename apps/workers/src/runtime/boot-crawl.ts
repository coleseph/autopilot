/**
 * The crawl role's wiring (T-950 §D2): the lane loops and nothing else. It claims no outbox topic,
 * registers no workflow and runs no scheduled job, so a crawler compromise reaches only the
 * crawl's own tables and the shared host budget.
 */
import { isLocalEnv } from '@autopilot/config';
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
        if (e.failed) ctx.log.warn('company pages check failed');
        else ctx.log.info('company pages checked', { count: e.checked });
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
