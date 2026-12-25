/**
 * One trace id per web request (T-817). The proxy mints a W3C `traceparent` and puts it on the
 * request, `signerFor` sends it on every server-side API call, and the error line logs the same id,
 * so the web's line and the API's lines for one request join on it. A `traceparent` the browser
 * sent is replaced, never trusted: the id exists to join our own logs.
 */
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;

function hex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');
}

export function newTraceId(): string {
  return hex(16);
}

export function newTraceparent(traceId: string = newTraceId()): string {
  return `00-${traceId}-${hex(8)}-01`;
}

/** The trace id of a valid `traceparent` value, else undefined. */
export function traceIdFrom(traceparent: string | null | undefined): string | undefined {
  return TRACEPARENT.exec(traceparent ?? '')?.[1];
}

/** The value to forward on an API call: only a well-formed `traceparent` goes out. */
export function validTraceparent(value: string | null | undefined): string | undefined {
  return TRACEPARENT.test(value ?? '') ? (value ?? undefined) : undefined;
}
