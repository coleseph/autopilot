/** Test helpers: an in-memory tracer so tests can run spans without initTracing(). */
import { context, propagation, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';

let installed: InMemorySpanExporter | undefined;

/**
 * Installs one in-memory tracer per test file and returns its exporter. The global provider can be
 * set only once, so a later call (a test after tools/test/otel-setup.ts) clears and reuses it.
 */
export function installTestTracer(): InMemorySpanExporter {
  if (installed !== undefined) {
    installed.reset();
    return installed;
  }
  const exporter = new InMemorySpanExporter();
  installed = exporter;
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
  trace.setGlobalTracerProvider(provider);
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  return exporter;
}

export function captureLogs(): {
  lines: () => Record<string, unknown>[];
  raw: () => string;
  stream: { write(s: string): void };
} {
  let buf = '';
  return {
    stream: { write: (s: string) => void (buf += s) },
    raw: () => buf,
    lines: () =>
      buf
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}
