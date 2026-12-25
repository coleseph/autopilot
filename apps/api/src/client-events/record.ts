/**
 * Crash and health events from the phone (T-936 section 4). Each event becomes metric points and
 * one `client.event` log line. Neither carries the user, the pairing, the address or the user
 * agent (D2): the events are not linked to anyone.
 */
import { AppError, routes, type ClientEvent } from '@autopilot/contracts';
import { defineCounter, defineHistogram } from '@autopilot/observability';
import type { Logger } from '../deps';

export const mobileSessions = defineCounter({
  name: 'mobile.sessions',
  description: 'Phone app sessions started, from app.start scaled by its sample rate',
  unit: '1',
  attributes: ['platform', 'app_version'],
  rollups: [['platform']],
});

export const mobileCrashes = defineCounter({
  name: 'mobile.crashes',
  description: 'Phone app JavaScript crashes by kind; js_fatal feeds the crash-free sessions SLO',
  unit: '1',
  attributes: ['platform', 'app_version', 'crash_kind'],
  rollups: [['platform', 'crash_kind']],
});

export const mobileColdStart = defineHistogram({
  name: 'mobile.cold_start',
  description: 'Phone app cold start time, sampled 1 in 10',
  unit: 'ms',
  attributes: ['platform'],
  boundaries: [250, 500, 1000, 1500, 2000, 3000, 4000, 6000, 10000, 20000],
});

export const mobileScreenSlow = defineCounter({
  name: 'mobile.screen_slow',
  description: 'Phone screens that took 500 ms or more to render, scaled by the sample rate',
  unit: '1',
  attributes: ['platform', 'screen'],
});

export const mobileCallFailed = defineCounter({
  name: 'mobile.call_failed',
  description: 'API calls the phone saw fail, by route and status class (network: no response)',
  unit: '1',
  attributes: ['platform', 'route', 'status_class', 'error_code'],
});

function statusClass(status: number): string {
  return status === 0 ? 'network' : `${String(Math.floor(status / 100))}xx`;
}

/** Records one event's metrics. */
export function recordClientEvent(ev: ClientEvent): void {
  const platform = ev.platform;
  switch (ev.name) {
    case 'app.start':
      mobileSessions.add(ev.sample, { platform, app_version: ev.appVersion });
      if (ev.sample === 10) mobileColdStart.record(ev.coldStartMs, { platform });
      return;
    case 'app.crash':
      mobileCrashes.add(1, { platform, app_version: ev.appVersion, crash_kind: ev.kind });
      return;
    case 'screen.slow':
      mobileScreenSlow.add(ev.sample, { platform, screen: ev.screen });
      return;
    case 'call.failed':
      mobileCallFailed.add(1, {
        platform,
        route: ev.route,
        status_class: statusClass(ev.status),
        error_code: ev.errorCode,
      });
  }
}

/** The event's fields for its log line: the event as sent, frames as [bundle, line, column]. */
export function clientEventLogFields(ev: ClientEvent): Record<string, unknown> {
  const common = {
    event: 'client.event',
    clientEvent: ev.name,
    sessionMs: ev.at,
    platform: ev.platform,
    osMajor: ev.osMajor,
    appVersion: ev.appVersion,
    buildId: ev.buildId,
  };
  switch (ev.name) {
    case 'app.start':
      return { ...common, coldStartMs: ev.coldStartMs, sample: ev.sample };
    case 'app.crash':
      return {
        ...common,
        crashKind: ev.kind,
        errorClass: ev.errorClass,
        screen: ev.screen,
        uptimeMs: ev.uptimeMs,
        restarted: ev.restarted,
        frames: ev.frames.map((f) => [f.b, f.l, f.c]),
      };
    case 'screen.slow':
      return { ...common, screen: ev.screen, renderMs: ev.renderMs, sample: ev.sample };
    case 'call.failed':
      return {
        ...common,
        route: ev.route,
        status: ev.status,
        errorCode: ev.errorCode,
        durationMs: ev.durationMs,
        // Not `traceId`: that key is this request's own trace, which the logger adds to every line.
        callTraceId: ev.traceId,
      };
  }
}

/**
 * The contract checks a route id's shape only (the route table imports it); a `call.failed` that
 * names a route outside the table refuses the whole batch, before anything is recorded (AC 1).
 */
export function unknownRoutes(events: readonly ClientEvent[]): { path: string; code: string }[] {
  return events.flatMap((ev, i) =>
    ev.name === 'call.failed' && !Object.hasOwn(routes, ev.route)
      ? [{ path: `events.${String(i)}.route`, code: 'invalid_value' }]
      : [],
  );
}

export function handleClientEvents(events: readonly ClientEvent[], logger: Logger): void {
  const unknown = unknownRoutes(events);
  if (unknown.length > 0) throw new AppError('invalid_request', 'Invalid request', unknown);
  for (const ev of events) {
    recordClientEvent(ev);
    logger.info(clientEventLogFields(ev), 'client event');
  }
}
