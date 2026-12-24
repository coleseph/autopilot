/**
 * The web server's own logs and metrics (T-817, F-43). Node runtime only: `instrumentation.ts`
 * imports this inside its Node branch. One shared redacting logger writes JSON lines to stdout, the
 * request counters leave as EMF lines, and everything Next prints through `console` is turned into
 * a line of the same shape without its text (Next's own handler prints raw error text and stacks).
 */
import {
  createLogger,
  defineCounter,
  defineHistogram,
  DURATION_BUCKETS_MS,
  initWebMetrics,
  type Counter,
  type Histogram,
  setMetricsStrict,
  type Logger,
} from '@autopilot/observability/web';
import { registerRequestCounter } from './request-count.js';
import {
  errorClassOf,
  reportRequestError,
  type RequestErrorContext,
  type RequestErrorRequest,
  type RequestErrorSink,
} from './request-error.js';

export const webRequests: Counter<never, never> = defineCounter({
  name: 'web.requests',
  description: 'Requests the web server received (pages, actions and routes, not static files)',
  unit: '1',
  attributes: [],
  rollups: [],
});

export const webRequestErrors: Counter<'web_kind', never> = defineCounter({
  name: 'web.request.errors',
  description: 'Requests that threw in the web server, by what it was doing',
  unit: '1',
  attributes: ['web_kind'],
  rollups: [[]],
});

export const webClientErrors: Counter<never, never> = defineCounter({
  name: 'web.client.errors',
  description: 'Screens that failed in a browser and reported it (error class and route only)',
  unit: '1',
  attributes: [],
  rollups: [],
});

const API_OUTCOMES = ['ok', 'client_error', 'server_error', 'failed'] as const;
export const webApiDuration: Histogram<'outcome', (typeof API_OUTCOMES)[number]> = defineHistogram({
  name: 'web.api.duration',
  description: 'Time the web server waited for an API call, by how it ended',
  unit: 'ms',
  attributes: ['outcome'],
  outcomes: API_OUTCOMES,
  boundaries: DURATION_BUCKETS_MS,
});

const KEY = Symbol.for('autopilot.web.logger');
type Holder = { [KEY]?: Logger };

/** The shared logger; created on first use. */
export function webLogger(env: Readonly<Record<string, string | undefined>> = process.env): Logger {
  const holder = globalThis as Holder;
  const existing = holder[KEY];
  if (existing) return existing;
  const level = env.LOG_LEVEL;
  const created = createLogger({
    service: 'web',
    env: env.AUTOPILOT_ENV ?? 'local',
    version: env.SERVICE_VERSION ?? 'dev',
    ...(level === 'debug' || level === 'info' || level === 'warn' || level === 'error'
      ? { level }
      : {}),
  });
  holder[KEY] = created;
  return created;
}

function sinkFor(log: Logger): RequestErrorSink {
  return {
    log: (line) => {
      const { event, route, routeType, method, errorClass, traceId, digest, errorCode } = line;
      log.error('web request error', {
        event,
        route,
        routeType,
        method,
        errorClass,
        traceId,
        ...(digest === undefined ? {} : { digest }),
        ...(errorCode === undefined ? {} : { errorCode }),
      });
    },
    count: (routeType) => {
      webRequestErrors.add(1, { web_kind: routeType });
    },
  };
}

/** `onRequestError` for the Node runtime. */
export function logRequestError(
  err: unknown,
  request: RequestErrorRequest,
  context: RequestErrorContext,
): void {
  reportRequestError(sinkFor(webLogger()), err, request, context);
}

const CONSOLE_LEVELS = {
  log: 'info',
  info: 'info',
  debug: 'debug',
  warn: 'warn',
  error: 'error',
} as const;

/**
 * Replaces the console methods. A call becomes one structured line with the level, the error class
 * and the digest when an error was passed, and never its text.
 */
export function redirectConsole(log: Logger, target: Console = console): void {
  for (const [method, level] of Object.entries(CONSOLE_LEVELS) as [
    keyof typeof CONSOLE_LEVELS,
    (typeof CONSOLE_LEVELS)[keyof typeof CONSOLE_LEVELS],
  ][]) {
    target[method] = (...args: unknown[]): void => {
      const err = args.find((a): a is Error => a instanceof Error);
      const digest = (err as { digest?: unknown } | undefined)?.digest;
      log[level]('web console output', {
        event: 'web_console',
        component: method,
        ...(err === undefined ? {} : { errorClass: errorClassOf(err) }),
        ...(typeof digest === 'string' && /^[\w-]{1,64}$/.test(digest) ? { digest } : {}),
      });
    };
  }
}

/** Starts the web server's observability: logger, console redirect, metrics, request counter. */
export function startWebObservability(env: Readonly<Record<string, string | undefined>>): void {
  const log = webLogger(env);
  redirectConsole(log);
  const deployed = env.AUTOPILOT_ENV === 'staging' || env.AUTOPILOT_ENV === 'prod';
  const mode =
    env.METRICS_EXPORT === 'emf' || env.METRICS_EXPORT === 'none'
      ? env.METRICS_EXPORT
      : deployed
        ? 'emf'
        : 'none';
  // Staging and prod drop a data point with a bad attribute instead of throwing (the API reads ENV).
  setMetricsStrict(!deployed);
  initWebMetrics(mode);
  const api = env.API_INTERNAL_ORIGIN;
  if (api !== undefined && api !== '') globalThis.fetch = timeApiCalls(globalThis.fetch, api);
  registerRequestCounter(() => {
    webRequests.add(1, {});
  });
}

/** One line for a screen that failed in a browser (the beacon route). */
export function logClientError(report: { errorClass: string; route: string }): void {
  webLogger().warn('web client error', {
    event: 'web_client_error',
    errorClass: report.errorClass,
    route: report.route,
  });
  webClientErrors.add(1, {});
}

/**
 * Times the calls to the API. Request duration as a whole cannot be seen from Next 16's hooks,
 * but the part we own, the wait for the API, can. Other hosts are left alone.
 */
export function timeApiCalls(
  inner: typeof fetch,
  apiOrigin: string,
  record: (ms: number, outcome: (typeof API_OUTCOMES)[number]) => void = (ms, outcome) => {
    webApiDuration.record(ms, { outcome });
  },
  now: () => number = () => performance.now(),
): typeof fetch {
  return async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith(`${apiOrigin}/`)) return inner(input, init);
    const start = now();
    try {
      const res = await inner(input, init);
      record(
        now() - start,
        res.status >= 500 ? 'server_error' : res.status >= 400 ? 'client_error' : 'ok',
      );
      return res;
    } catch (err) {
      record(now() - start, 'failed');
      throw err;
    }
  };
}
