/**
 * The `send.route_health` scheduled job (T-959 part 2, docs/design/T-959.md D7-D9). Once a day,
 * for each hiring system and send route: read the window under system scope `send_health`, ask the
 * pure rule `decideRouteHealth`, and record the day. The record recounts the window in the database
 * and closes the route in the same transaction when the rule says so. Nothing here widens a route.
 *
 * Each route runs in its own transaction, so one failing route does not stop the others. A failure
 * or an unreadable window throws at the end, so the scheduler records the run as failed and the
 * stale-job alarm fires.
 */
import { decideRouteHealth } from '@autopilot/core';
import {
  readRouteWindow,
  recordRouteHealth,
  SEND_ATS,
  SEND_ROUTES,
  type DataAccess,
  type RouteHealthOutcome,
  type SendAts,
  type SendRoute,
} from '@autopilot/db';
import { currentOrigin, type Logger } from '@autopilot/observability';
import { METRIC_EVENTS } from '@autopilot/observability/alert-rules';

export interface RouteHealthDeps {
  readonly data: DataAccess;
  readonly log: Logger;
  /** Test seam. */
  readonly now?: () => Date;
}

export type RouteHealthSummary = Readonly<
  Record<`${SendAts}:${SendRoute}`, RouteHealthOutcome | 'failed'>
>;

async function oneRoute(deps: RouteHealthDeps, ats: SendAts, route: SendRoute, asOf: Date) {
  const origin = currentOrigin();
  return deps.data.withSystemTx(
    { scope: 'send_health', reason: 'measure automatic sends', trace: origin },
    async (tx) => {
      const window = await readRouteWindow(tx, ats, route, asOf);
      const health = decideRouteHealth({
        auto: window.auto,
        hand: window.hand,
        incident: window.incident,
      });
      if (health.decision === 'invalid_window')
        throw new Error('route health window did not parse');
      return recordRouteHealth(tx, {
        ats,
        route,
        asOf,
        decision:
          health.decision === 'close'
            ? { decision: 'close', reason: health.reason }
            : { decision: health.decision },
        upperBound: health.upperBound,
        traceId: origin.traceId,
      });
    },
  );
}

export async function runRouteHealth(deps: RouteHealthDeps): Promise<RouteHealthSummary> {
  const asOf = (deps.now ?? (() => new Date()))();
  const summary: Record<string, RouteHealthOutcome | 'failed'> = {};
  for (const ats of SEND_ATS)
    for (const route of SEND_ROUTES) {
      const key = `${ats}:${route}`;
      try {
        const outcome = await oneRoute(deps, ats, route, asOf);
        summary[key] = outcome;
        const fields = { event: 'send.route_health', route: key, outcome };
        if (outcome === 'close')
          deps.log.warn('send route closed by the health monitor', {
            ...fields,
            event: METRIC_EVENTS.sendRouteClosed,
          });
        else deps.log.info('send route health recorded', fields);
      } catch (err) {
        summary[key] = 'failed';
        deps.log.error('send route health failed', { event: 'send.route_health', route: key, err });
      }
    }
  const failed = Object.values(summary).filter((o) => o === 'failed').length;
  if (failed > 0) throw new Error(`send route health failed for ${String(failed)} route(s)`);
  return summary as RouteHealthSummary;
}
