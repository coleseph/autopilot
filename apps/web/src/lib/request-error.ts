/**
 * What the web server records when a request fails (T-817, F-43). Next hands `onRequestError` the
 * thrown value, and an error from an API call can carry text from a person's data, so the line
 * holds only the route, the route type, the method, the error class, the digest the person sees on
 * the error page, and a trace id. It never holds the message or the stack. Pure: the logger and the
 * counter come in as arguments so a test can plant a secret in an error and read the line.
 */
import { ERROR_CODES } from '@autopilot/contracts';

export type RouteType = 'render' | 'route' | 'action' | 'proxy';

export interface RequestErrorRequest {
  readonly path: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

export interface RequestErrorContext {
  readonly routePath: string;
  readonly routeType: string;
}

export interface RequestErrorLine {
  readonly event: 'web_request_error';
  readonly route: string;
  readonly routeType: string;
  readonly method: string;
  readonly errorClass: string;
  readonly traceId: string;
  readonly digest?: string;
  readonly errorCode?: string;
}

export interface RequestErrorSink {
  /** One structured line, at error level. */
  log(line: RequestErrorLine): void;
  /** Counts the failure (`web.request.errors`). */
  count(routeType: string): void;
}

const ROUTE_TYPES: readonly string[] = ['render', 'route', 'action', 'proxy'];
const DIGEST = /^[\w-]{1,64}$/;
const TRACEPARENT = /^00-([0-9a-f]{32})-[0-9a-f]{16}-[0-9a-f]{2}$/;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/** `/review/[applicationId]` becomes `/review/:applicationId`: the log field takes no brackets. */
export function routeOf(routePath: string): string {
  const route = routePath
    .replace(/\[\[?\.{0,3}([A-Za-z0-9_]+)\]?\]/g, ':$1')
    .replace(/[^\w:/.-]/g, '')
    .slice(0, 64);
  return route === '' ? '/' : route;
}

export function errorClassOf(err: unknown): string {
  const name = err instanceof Error ? err.name : typeof err;
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : 'Error';
}

function header(headers: RequestErrorRequest['headers'], name: string): string | undefined {
  const v = headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/** 32 hex characters from the Web Crypto API (Node's own crypto module is reserved for the client assertion). */
function freshTraceId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

/** The caller's trace id when it sent a W3C `traceparent`, else a fresh one. */
export function traceIdOf(headers: RequestErrorRequest['headers']): string {
  const m = TRACEPARENT.exec(header(headers, 'traceparent') ?? '');
  return m?.[1] ?? freshTraceId();
}

export function reportRequestError(
  sink: RequestErrorSink,
  err: unknown,
  request: RequestErrorRequest,
  context: RequestErrorContext,
): void {
  const digest = (err as { digest?: unknown } | null)?.digest;
  const code = (err as { code?: unknown } | null)?.code;
  const routeType = ROUTE_TYPES.includes(context.routeType) ? context.routeType : 'other';
  sink.log({
    event: 'web_request_error',
    route: routeOf(context.routePath),
    routeType,
    method: METHODS.has(request.method) ? request.method : 'OTHER',
    errorClass: errorClassOf(err),
    traceId: traceIdOf(request.headers),
    ...(typeof digest === 'string' && DIGEST.test(digest) ? { digest } : {}),
    // The API's error code is a closed token, so it is safe; its message is never read.
    ...(typeof code === 'string' && (ERROR_CODES as readonly string[]).includes(code)
      ? { errorCode: code }
      : {}),
  });
  sink.count(routeType);
}
