/**
 * The web server's own logs and metrics (T-817, F-43). Node runtime only: `instrumentation.ts`
 * imports this inside its Node branch. One shared redacting logger writes JSON lines to stdout, the
 * request counters leave as EMF lines, and everything Next prints through `console` is turned into
 * a line of the same shape without its text (Next's own handler prints raw error text and stacks).
 */
import {
  createLogger,
  defineCounter,
  initWebMetrics,
  type Counter,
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
  registerRequestCounter(() => {
    webRequests.add(1, {});
  });
}
