import { SCHEDULED_JOBS, type ScheduledJobName } from '@autopilot/contracts';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  bindRequestPrincipal,
  currentOrigin,
  NoActiveSpanError,
  startRequestTrace,
  withSystemTrace,
  withWorkflowTrace,
} from './origin.js';
import { installTestTracer } from './test-support.js';
import { injectCarrier, withSpan } from './tracing.js';

const JOB = Object.keys(SCHEDULED_JOBS)[0] as ScheduledJobName;
const HEX32 = /^[0-9a-f]{32}$/;

describe('origin helpers (T-805)', () => {
  let exporter: ReturnType<typeof installTestTracer>;
  const getSpans = () => exporter.getFinishedSpans();
  beforeAll(() => {
    exporter = installTestTracer();
  });

  it('refuse to make or read an origin outside a span', async () => {
    expect(() => currentOrigin()).toThrow(NoActiveSpanError);
    await withSpan('no origin here', () => {
      expect(() => currentOrigin()).toThrow(NoActiveSpanError);
      return Promise.resolve();
    });
  });

  it('a request origin carries the given trace id, its carrier, and later the principal', () => {
    const traceId = 'a'.repeat(32);
    const req = startRequestTrace({ traceId, name: 'request' });
    expect(req.origin).toMatchObject({ kind: 'request', traceId, audience: null, sessionId: null });
    let seen: unknown;
    req.enter(() => {
      expect(trace.getActiveSpan()?.spanContext().traceId).toBe(traceId);
      expect(injectCarrier()?.traceparent).toContain(`-${traceId}-`);
      bindRequestPrincipal({ audience: 'web', sessionId: 'sess_1' });
      seen = currentOrigin();
    });
    req.end();
    expect(seen).toMatchObject({
      kind: 'request',
      traceId,
      audience: 'web',
      sessionId: 'sess_1',
      carrier: { traceparent: expect.stringContaining(traceId) as string },
    });
  });

  it('an origin outlives neither its span nor its trace', async () => {
    const req = startRequestTrace({ traceId: 'b'.repeat(32), name: 'request' });
    let leaked: (() => unknown) | undefined;
    req.enter(() => {
      leaked = () => currentOrigin();
    });
    req.end();
    // Out of the request's context there is no origin, and inside another trace it is refused.
    expect(() => leaked?.()).toThrow(NoActiveSpanError);
    await withSpan('other', () => {
      expect(() => leaked?.()).toThrow(NoActiveSpanError);
      return Promise.resolve();
    });
  });

  it('a workflow origin continues the carrier trace and names the workflow', async () => {
    const carrier = {
      traceparent: `00-${'c'.repeat(32)}-${'d'.repeat(16)}-01`,
    };
    const origin = await withWorkflowTrace(carrier, 'workflow x', 'outbox:1', () =>
      Promise.resolve(currentOrigin()),
    );
    expect(origin).toMatchObject({
      kind: 'workflow',
      traceId: 'c'.repeat(32),
      workflowId: 'outbox:1',
    });
  });

  it('a workflow without a carrier gets a real new root, never a made-up id', async () => {
    const origin = await withWorkflowTrace(undefined, 'workflow y', 'wf-2', () =>
      Promise.resolve(currentOrigin()),
    );
    expect(origin.traceId).toMatch(HEX32);
    expect(origin.traceId).not.toBe('0'.repeat(32));
  });

  it('a system origin starts its own root span and names the job', async () => {
    const outer = await withSpan('outer', () => withSystemTrace(JOB, (o) => Promise.resolve(o)));
    expect(outer).toMatchObject({ kind: 'system', job: JOB });
    expect(outer.traceId).toMatch(HEX32);
  });

  it('ending a request twice is harmless and a failed end marks the span as an error', () => {
    const req = startRequestTrace({ traceId: 'e'.repeat(32), name: 'request' });
    req.end(true);
    req.end(false);
    const span = getSpans().find((x) => x.spanContext().traceId === 'e'.repeat(32));
    expect(span?.status.code).toBe(SpanStatusCode.ERROR);
  });

  it('binding a principal outside a request origin changes nothing', async () => {
    bindRequestPrincipal({ audience: 'web', sessionId: 'x' }); // no store at all
    const origin = await withSystemTrace(JOB, () => {
      bindRequestPrincipal({ audience: 'web', sessionId: 'x' }); // a system origin
      return Promise.resolve(currentOrigin());
    });
    expect(origin).toMatchObject({ kind: 'system', job: JOB });
    expect(origin).not.toHaveProperty('audience');
  });

  it('a workflow without an id is refused, not given a made-up one', async () => {
    await expect(
      withWorkflowTrace(undefined, 'workflow z', undefined, () => Promise.resolve(1)),
    ).rejects.toThrow(NoActiveSpanError);
  });
});
