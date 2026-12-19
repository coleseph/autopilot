/** Process-level OpenTelemetry start-up. Only `apps/*` call this (design section 3.1). */
import { propagation } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import { NodeSDK } from '@opentelemetry/sdk-node';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { sanitizeSpanAttributes } from './tracing.js';

export interface TracingOptions {
  service: 'api' | 'workers' | 'web' | 'extension';
  version: string;
  exporter?: SpanExporter;
}

/** Wraps an exporter so span attributes pass the allow-list before leaving the process. */
export function redactingExporter(inner: SpanExporter): SpanExporter {
  return {
    export(spans: ReadableSpan[], cb) {
      const clean = spans.map(
        (s) =>
          Object.create(s, {
            attributes: { value: sanitizeSpanAttributes(s.attributes) },
          }) as ReadableSpan,
      );
      inner.export(clean, cb);
    },
    shutdown: () => inner.shutdown(),
    forceFlush: () => inner.forceFlush?.() ?? Promise.resolve(),
  };
}

export function initTracing(options: TracingOptions): { shutdown(): Promise<void> } {
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  const sdk = new NodeSDK({
    serviceName: `autopilot-${options.service}`,
    contextManager: new AsyncLocalStorageContextManager(),
    ...(options.exporter
      ? { spanProcessors: [new BatchSpanProcessor(redactingExporter(options.exporter))] }
      : {}),
    instrumentations: [
      new HttpInstrumentation(),
      // Query parameters (row values) never enter spans.
      new PgInstrumentation({ enhancedDatabaseReporting: false }),
    ],
  });
  sdk.start();
  return { shutdown: () => sdk.shutdown() };
}
