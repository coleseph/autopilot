/**
 * One page render, one trace (T-805 section 6). The proxy mints a trace id for each incoming
 * request and sets it on the request as an internal header, after dropping any copy the visitor
 * sent. Server code reads it back, so every API call in the render joins the same trace with its
 * own span id. The browser never supplies, and the web server never forwards, a trace id.
 */
import { isValidTraceId, toHex } from '@autopilot/app-client';

export const RENDER_TRACE_HEADER = 'x-ap-render-trace';

/** 16 random bytes as 32 hex characters, never all zero (the W3C trace context rule). */
export function mintRenderTraceId(random: (n: number) => Uint8Array = randomBytes): string {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const hex = toHex(random(16));
    if (isValidTraceId(hex)) return hex;
  }
  throw new Error('random source returned only zeros');
}

const randomBytes = (n: number): Uint8Array => crypto.getRandomValues(new Uint8Array(n));

/** The render's trace id from the request headers, or undefined when it is absent or malformed. */
export function renderTraceOf(headers: Pick<Headers, 'get'>): string | undefined {
  const value = headers.get(RENDER_TRACE_HEADER);
  return value !== null && isValidTraceId(value) ? value : undefined;
}

/** The request headers for a downstream handler: the visitor's copy dropped, ours set. */
export function withRenderTrace(
  incoming: Headers,
  random: (n: number) => Uint8Array = randomBytes,
): Headers {
  const headers = new Headers(incoming);
  headers.delete(RENDER_TRACE_HEADER);
  headers.set(RENDER_TRACE_HEADER, mintRenderTraceId(random));
  return headers;
}
