// W3C traceparent for every call (T-904 D7, T-805). Random bytes come from the transport's
// platform source (crypto.getRandomValues behind a port), never Math.random.
const HEX = '0123456789abcdef';
const TRACE_ID = /^[0-9a-f]{32}$/u;

export type RandomBytes = (n: number) => Uint8Array;

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += HEX.charAt(b >> 4) + HEX.charAt(b & 15);
  return out;
}

/** A 32-hex trace id that is not all zeros. */
export function isValidTraceId(id: unknown): id is string {
  return typeof id === 'string' && TRACE_ID.test(id) && /[1-9a-f]/u.test(id);
}

function fresh(random: RandomBytes, n: number): string {
  // An all-zero id is invalid in W3C trace context, so draw again (bounded: a source that only
  // returns zeros is broken, and the call must not go out with a made-up id).
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const bytes = random(n);
    if (bytes.length !== n) throw new Error('random source returned the wrong length');
    const hex = toHex(bytes);
    if (/[1-9a-f]/u.test(hex)) return hex;
  }
  throw new Error('random source returned only zeros');
}

/**
 * `00-<trace>-<span>-01`. The trace id is `joinTraceId` when it is valid and non-zero, otherwise a
 * fresh one (an invalid value is replaced, never sent). The span id is always fresh.
 */
export function newTraceparent(random: RandomBytes, joinTraceId?: string): string {
  const trace = isValidTraceId(joinTraceId) ? joinTraceId : fresh(random, 16);
  return `00-${trace}-${fresh(random, 8)}-01`;
}
