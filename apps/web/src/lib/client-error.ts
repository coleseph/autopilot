/**
 * The client error beacon (T-817). An error boundary tells the server that a screen failed, and
 * says only the error class and the route. Nothing from the message, the stack, the query or the
 * visitor travels, and the server checks every field again, because anyone can post to this route.
 */
import { ClientErrorBeacon } from '@autopilot/contracts';

export const CLIENT_ERROR_PATH = '/beacon/error';
export const CLIENT_ERROR_MAX_BYTES = 512;
/** Fixed window per process: a flood of beacons cannot flood the logs. */
export const CLIENT_ERROR_PER_MINUTE = 120;

export interface ClientErrorReport {
  readonly errorClass: string;
  readonly route: string;
}

/**
 * The phone pages (/m/*) carry pairing codes, step-up tickets and state in the URL fragment (T-902),
 * so nothing is reported from them, and the server drops a report that names one.
 */
export function isReportableRoute(pathname: string): boolean {
  return !/^\/m(?:[/?#]|$)/.test(pathname);
}

const ID_SEGMENT = /^(?:[0-9a-f]{8}-[0-9a-f-]{27}|\d+|[\w-]{20,})$/i;

/** A pathname without query or fragment, at most six segments, ids replaced: `/review/:id`. */
export function routeOfPath(path: string): string {
  const cut = path.search(/[?#]/);
  const segments = (cut === -1 ? path : path.slice(0, cut))
    .split('/')
    .filter((s) => s !== '')
    .slice(0, 6)
    .map((s) => (ID_SEGMENT.test(s) ? ':id' : s.replace(/[^\w.-]/g, '')));
  return `/${segments.join('/')}`.slice(0, 64);
}

/** The report a request body holds, or undefined when it is not exactly that. */
export function parseClientError(text: string): ClientErrorReport | undefined {
  if (text.length > CLIENT_ERROR_MAX_BYTES) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = ClientErrorBeacon.safeParse(json);
  return parsed.success
    ? { errorClass: parsed.data.errorClass, route: routeOfPath(parsed.data.route) }
    : undefined;
}

/** A fixed-window counter: true while the window has room. */
export function createWindow(limit: number, now: () => number = Date.now): () => boolean {
  let start = 0;
  let used = 0;
  return () => {
    const t = now();
    if (t - start >= 60_000) {
      start = t;
      used = 0;
    }
    used += 1;
    return used <= limit;
  };
}
