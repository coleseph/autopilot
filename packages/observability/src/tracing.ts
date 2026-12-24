/** OpenTelemetry setup and propagation (T-105 design section 3). */
import {
  context,
  propagation,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
} from '@opentelemetry/api';
import { z } from 'zod';
import { SAFE_KEYS } from './fields.js';
import { sanitizeValue } from './redact.js';

export const TraceCarrierSchema = z.object({
  traceparent: z.string().regex(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/),
  tracestate: z.string().max(512).optional(),
});
export type TraceCarrier = z.infer<typeof TraceCarrierSchema>;

const TRACER = 'autopilot';
const ZERO_TRACE = '0'.repeat(32);

/** Formats a 128-bit hex trace id as a UUID-shaped string (8-4-4-4-12). */
export function traceIdToUuid(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export function uuidToTraceId(uuid: string): string {
  return uuid.replaceAll('-', '');
}

/**
 * The active trace id in its W3C 32-hex form (the same value as the API's `req.id` and every
 * `trace_id` column, T-805), or null outside a span. For log lines only: a row that is written to
 * the database takes its id from `currentOrigin()`, which throws without one.
 */
export function currentTraceId(): string | null {
  const ctx = trace.getActiveSpan()?.spanContext();
  if (!ctx || ctx.traceId === ZERO_TRACE) return null;
  return ctx.traceId;
}

export function currentSpanId(): string | null {
  return trace.getActiveSpan()?.spanContext().spanId ?? null;
}

/** Carrier for the active context; put it in workflow inputs and outbox rows (ids only). */
export function injectCarrier(): TraceCarrier | undefined {
  const raw: Record<string, string> = {};
  propagation.inject(context.active(), raw);
  const parsed = TraceCarrierSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export async function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  attributes?: Attributes,
): Promise<T> {
  return await trace
    .getTracer(TRACER)
    .startActiveSpan(name, attributes ? { attributes } : {}, async (span) => {
      try {
        return await fn(span);
      } catch (err) {
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw err;
      } finally {
        span.end();
      }
    });
}

/**
 * Runs `fn` as a child span of the carrier's trace. A missing or malformed carrier
 * starts a new root span (never trusted, only linked).
 */
export function withExtractedContext<T>(
  carrier: TraceCarrier | undefined,
  name: string,
  fn: () => Promise<T>,
): Promise<T> {
  const parsed = TraceCarrierSchema.safeParse(carrier);
  const parent = parsed.success
    ? propagation.extract(context.active(), parsed.data)
    : context.active();
  const root = parsed.success ? parent : trace.deleteSpan(parent);
  return context.with(root, () => withSpan(name, () => fn()));
}

const ALLOWED_PREFIXES = [
  'http.',
  'url.path',
  'url.scheme',
  'net.',
  'server.',
  'db.system',
  'db.operation',
  'rpc.',
  'ap.',
];
const ALLOWED_KEYS: ReadonlySet<string> = new Set(SAFE_KEYS);

/** Keeps only allow-listed span attributes; `db.statement`, `url.query` and everything else is dropped. */
export function sanitizeSpanAttributes(attrs: Attributes): Attributes {
  const out: Attributes = {};
  for (const [k, v] of Object.entries(attrs)) {
    if (!ALLOWED_KEYS.has(k) && !ALLOWED_PREFIXES.some((p) => k.startsWith(p))) continue;
    if (k === 'http.url' || k === 'http.target') continue;
    const s = sanitizeValue(v);
    if (s !== undefined) out[k] = s;
  }
  return out;
}
