import { trace } from '@opentelemetry/api';
import { describe, expect, it } from 'vitest';
import { installTestTracer } from './test-support.js';

/**
 * tools/test/otel-setup.ts has already installed a tracer before this file runs. A test that
 * installs its own (Gmail's span assertions do) must still see its spans: the global provider can
 * be set only once, so the second install reuses the first and hands back its exporter.
 */
describe('installTestTracer after the setup file ran', () => {
  it('delivers spans to the exporter a later install returns', () => {
    const first = installTestTracer();
    trace.getTracer('t').startSpan('before').end();
    const second = installTestTracer();
    expect(second).toBe(first);
    expect(second.getFinishedSpans()).toEqual([]); // a second install starts clean
    trace.getTracer('t').startSpan('after').end();
    expect(second.getFinishedSpans().map((s) => s.name)).toEqual(['after']);
  });
});
