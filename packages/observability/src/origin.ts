/**
 * T-805 (docs/design/T-805.md section 3): the only place a `TraceOrigin` is made. Each helper
 * returns an origin only from inside a live span and throws `NoActiveSpanError` otherwise, so no
 * write can carry a null or an invented trace id. Nothing else may build the object shape; a lint
 * rule bans it outside this file and its tests.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import {
  context,
  SpanStatusCode,
  trace,
  TraceFlags,
  type Context,
  type Span,
} from '@opentelemetry/api';
import type { Audience, SystemTask, TraceId, TraceOrigin } from '@autopilot/contracts';
import type { ScheduledJobName } from '@autopilot/contracts';
import { injectCarrier, withExtractedContext, withSpan, type TraceCarrier } from './tracing.js';

const TRACER = 'autopilot';
const ZERO_TRACE = '0'.repeat(32);

export class NoActiveSpanError extends Error {
  constructor(what: string) {
    super(`no active trace: ${what}`);
    this.name = 'NoActiveSpanError';
  }
}

interface Store {
  origin: TraceOrigin;
}
const store = new AsyncLocalStorage<Store>();

/** The active span's trace id and carrier, or a throw. */
function live(what: string): { traceId: TraceId; carrier: TraceCarrier } {
  const ctx = trace.getActiveSpan()?.spanContext();
  if (ctx === undefined || ctx.traceId === ZERO_TRACE) throw new NoActiveSpanError(what);
  const carrier = injectCarrier();
  if (carrier === undefined) throw new NoActiveSpanError(`${what}: no propagator`);
  return { traceId: ctx.traceId, carrier };
}

/**
 * The origin of the work running now. It must belong to the live span: an origin left in the store
 * after its span ended, or from another trace, is refused rather than written.
 */
export function currentOrigin(): TraceOrigin {
  const s = store.getStore();
  if (s === undefined) throw new NoActiveSpanError('no origin in scope');
  const { traceId } = live('origin without a span');
  if (traceId !== s.origin.traceId) throw new NoActiveSpanError('origin belongs to another trace');
  return s.origin;
}

/** A fresh W3C trace id, for a request that arrives with none to adopt (the admin app). */
export function newTraceId(): TraceId {
  return randomBytes(16).toString('hex');
}

export interface RequestTrace {
  /** The origin as started: audience and session are still null. Read `currentOrigin()` for the bound one. */
  readonly origin: TraceOrigin;
  /** Runs `next` with the request's span and origin in scope (Fastify: call it inside the first onRequest hook). */
  enter(next: () => void): void;
  /** Ends the request span. Call once, from onResponse or on abort. */
  end(failed?: boolean): void;
}

/**
 * Starts the request's span with `traceId` as its trace id (the API's `req.id`, which already
 * adopted a valid incoming `traceparent`). The audience and session are filled in later by
 * `bindRequestPrincipal`, once the principal resolves.
 */
export function startRequestTrace(opts: { traceId: TraceId; name: string }): RequestTrace {
  const parent = trace.setSpanContext(context.active(), {
    traceId: opts.traceId,
    spanId: randomBytes(8).toString('hex'),
    traceFlags: TraceFlags.SAMPLED,
    isRemote: true,
  });
  const span: Span = trace.getTracer(TRACER).startSpan(opts.name, {}, parent);
  const ctx: Context = trace.setSpan(parent, span);
  // Read from the span itself, not the global context: the request still gets a valid origin when no
  // tracer provider is installed (the span is then non-recording but keeps the trace id).
  const sc = span.spanContext();
  const origin: TraceOrigin = {
    kind: 'request',
    traceId: sc.traceId,
    carrier: { traceparent: `00-${sc.traceId}-${sc.spanId}-0${sc.traceFlags & 1}` },
    audience: null,
    sessionId: null,
  };
  const s: Store = { origin };
  let ended = false;
  return {
    origin,
    enter: (next) => {
      context.with(ctx, () => {
        store.run(s, next);
      });
    },
    end: (failed = false) => {
      if (ended) return;
      ended = true;
      if (failed) span.setStatus({ code: SpanStatusCode.ERROR });
      span.end();
    },
  };
}

/** Records who the request runs as, once known. A no-op outside a request origin. */
export function bindRequestPrincipal(p: { audience: Audience; sessionId: string | null }): void {
  const s = store.getStore();
  if (s === undefined || s.origin.kind !== 'request') return;
  s.origin = { ...s.origin, audience: p.audience, sessionId: p.sessionId };
}

/**
 * Runs a workflow body as a child span of the carrier's trace, with a `workflow` origin in scope.
 * A missing or malformed carrier starts a new root span (never trusted, only linked); the outbox
 * refuses such rows at dispatch (T-805 part 3).
 */
export function withWorkflowTrace<T>(
  carrier: TraceCarrier | undefined,
  name: string,
  workflowId: string | undefined,
  fn: () => Promise<T>,
): Promise<T> {
  // A workflow always has an id; refusing here keeps a made-up one out of every row it writes.
  if (workflowId === undefined)
    return Promise.reject(new NoActiveSpanError('workflow without an id'));
  return withExtractedContext(carrier, name, () => {
    const l = live('workflow');
    const origin: TraceOrigin = {
      kind: 'workflow',
      traceId: l.traceId,
      carrier: l.carrier,
      workflowId,
    };
    return store.run({ origin }, fn);
  });
}

/** Starts a root span named `system <job>` and hands `fn` a `system` origin. */
export function withSystemTrace<T>(
  job: ScheduledJobName | SystemTask,
  fn: (origin: TraceOrigin) => Promise<T>,
): Promise<T> {
  return context.with(trace.deleteSpan(context.active()), () =>
    withSpan(`system ${job}`, () => {
      const l = live('system');
      const origin: TraceOrigin = { kind: 'system', traceId: l.traceId, carrier: l.carrier, job };
      return store.run({ origin }, () => fn(origin));
    }),
  );
}
