/**
 * Crash and health events from the phone (T-936 section 4). Each event becomes metric points and
 * one `client.event` log line. Neither carries the user, the pairing, the address or the user
 * agent (D2): the events are not linked to anyone.
 */
import { AppError, routes, screenMetricKey, type ClientEvent } from '@autopilot/contracts';
import { defineCounter, defineHistogram } from '@autopilot/observability';
import type { KvStore } from '@autopilot/kv';
import type { Logger } from '../deps';

const mobileSessions = defineCounter({
  name: 'mobile.sessions',
  description: 'Phone app sessions started, from app.start scaled by its sample rate',
  unit: '1',
  attributes: ['platform', 'app_version'],
  rollups: [['platform']],
});

const mobileCrashes = defineCounter({
  name: 'mobile.crashes',
  description: 'Phone app JavaScript crashes by kind; js_fatal feeds the crash-free sessions SLO',
  unit: '1',
  attributes: ['platform', 'app_version', 'crash_kind'],
  rollups: [['platform', 'crash_kind']],
});

const mobileColdStart = defineHistogram({
  name: 'mobile.cold_start',
  description: 'Phone app cold start time, sampled 1 in 10',
  unit: 'ms',
  attributes: ['platform'],
  boundaries: [250, 500, 1000, 1500, 2000, 3000, 4000, 6000, 10000, 20000],
});

const mobileScreenSlow = defineCounter({
  name: 'mobile.screen_slow',
  description: 'Phone screens that took 500 ms or more to render, scaled by the sample rate',
  unit: '1',
  attributes: ['platform', 'screen'],
});

const mobileCallFailed = defineCounter({
  name: 'mobile.call_failed',
  description: 'API calls the phone saw fail, by route and status class (network: no response)',
  unit: '1',
  attributes: ['platform', 'route', 'status_class', 'error_code'],
});

const eventsOverQuota = defineCounter({
  name: 'mobile.events_over_quota',
  description:
    'Phone events past the per-user hourly quota: answered 202, neither counted nor logged',
  unit: '1',
  attributes: ['platform', 'client_event'],
});

/**
 * Per-user hourly quota on the events that feed the crash alarms (second review of #659). The rate
 * class alone lets one account post 120 batches of 20 sampled starts an hour, enough to move the
 * crash-free metric and trip the crash-loop page by itself. A real phone sends one app.start per
 * session at 1 in 10, so 6 is about 60 cold starts an hour, and at most 10 crashes per session.
 */
const CLIENT_EVENT_QUOTA: Readonly<Partial<Record<ClientEvent['name'], number>>> = {
  'app.start': 6,
  'app.crash': 10,
};
export const CLIENT_EVENT_QUOTA_WINDOW_SECONDS = 3600;

/** Answers whether this user's next event of a quota'd kind may still be counted. */
type QuotaCheck = (name: ClientEvent['name'], cap: number) => Promise<boolean>;

/**
 * The quota in the shared KV store, keyed by the user as the rate limiter is. The key is never
 * logged and expires with the window. With no user nothing is counted (the route needs a session).
 * A KV failure fails open: an outage must not hide a real crash loop, and the rate class, which
 * fails closed, still bounds what one account sends.
 */
export function kvQuota(kv: Pick<KvStore, 'incr'>, userId: string | undefined): QuotaCheck {
  return async (name, cap) => {
    if (userId === undefined) return false;
    try {
      return (
        (await kv.incr(`client-events:${name}:${userId}`, CLIENT_EVENT_QUOTA_WINDOW_SECONDS)) <= cap
      );
    } catch {
      return true;
    }
  };
}

function statusClass(status: number): string {
  return status === 0 ? 'network' : `${String(Math.floor(status / 100))}xx`;
}

/** Records one event's metrics. */
function recordClientEvent(ev: ClientEvent): void {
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
      mobileScreenSlow.add(ev.sample, { platform, screen: screenMetricKey(ev.screen) });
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
function clientEventLogFields(ev: ClientEvent): Record<string, unknown> {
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
function unknownRoutes(events: readonly ClientEvent[]): { path: string; code: string }[] {
  return events.flatMap((ev, i) =>
    ev.name === 'call.failed' && !Object.hasOwn(routes, ev.route)
      ? [{ path: `events.${String(i)}.route`, code: 'invalid_value' }]
      : [],
  );
}

export async function handleClientEvents(
  events: readonly ClientEvent[],
  logger: Logger,
  withinQuota: QuotaCheck,
): Promise<void> {
  const unknown = unknownRoutes(events);
  if (unknown.length > 0) throw new AppError('invalid_request', 'Invalid request', unknown);
  for (const ev of events) {
    const cap = CLIENT_EVENT_QUOTA[ev.name];
    if (cap !== undefined && !(await withinQuota(ev.name, cap))) {
      eventsOverQuota.add(1, { platform: ev.platform, client_event: ev.name });
      continue;
    }
    recordClientEvent(ev);
    logger.info(clientEventLogFields(ev), 'client event');
  }
}
