/**
 * Test-only trace origins (T-805). Its own entry point (`@autopilot/contracts/testing`), because the
 * main entry ships to the web and mobile bundles and this file uses node:crypto.
 */
import { randomBytes } from 'node:crypto';
import { TraceIdSchema, type TraceOrigin } from './trace';

/**
 * A `system` origin with a fresh random trace id, for tests that call a carrier (`applyTransition`,
 * `enqueueOutbox`) directly without a span. Production code never imports it: tools/ci/trace-origin
 * fails the build if a non-test file does.
 */
export function testTraceOrigin(traceId: string = randomBytes(16).toString('hex')): TraceOrigin {
  const id = TraceIdSchema.parse(traceId);
  return {
    kind: 'system',
    traceId: id,
    carrier: { traceparent: `00-${id}-${randomBytes(8).toString('hex')}-01` },
    job: 'ops_script',
  };
}
