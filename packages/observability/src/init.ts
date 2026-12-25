/** Process-level OpenTelemetry start-up. Only `apps/*` call this (design section 3.1). */
import { metrics, propagation } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { W3CTraceContextPropagator } from '@opentelemetry/core';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { PgInstrumentation } from '@opentelemetry/instrumentation-pg';
import {
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { NodeSDK } from '@opentelemetry/sdk-node';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base';
import { BatchSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { EmfMetricExporter } from './emf.js';
import { sanitizeSpanAttributes } from './tracing.js';
import { bindDbMetrics } from './db-metrics.js';

export interface TracingOptions {
  service: 'api' | 'workers' | 'web' | 'extension' | 'ops' | 'admin';
  version?: string;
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

export type MetricsExport = 'emf' | 'none';

export interface MetricsOptions {
  /** `emf` in deployed environments, `none` in tests (METRICS_EXPORT). */
  readonly mode: MetricsExport;
  readonly service: 'api' | 'workers' | 'admin' | 'web';
  /** Export interval; 60 s in deployed environments. */
  readonly intervalMs?: number;
  readonly exporter?: PushMetricExporter;
}

export interface MetricsHandle {
  /** Exports what has been recorded so far (gracefulStop calls it before exit). */
  forceFlush(): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * Installs the global MeterProvider (T-718 D1). With `none`, nothing is installed and the
 * instruments in metrics.ts stay no-ops.
 */
export function initMetrics(options: MetricsOptions): MetricsHandle {
  if (options.mode === 'none')
    return { forceFlush: () => Promise.resolve(), shutdown: () => Promise.resolve() };
  const provider = new MeterProvider({
    readers: [
      new PeriodicExportingMetricReader({
        exporter: options.exporter ?? new EmfMetricExporter(),
        exportIntervalMillis: options.intervalMs ?? 60_000,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(provider);
  // T-718 §4.1: transitions into review report their latency after commit.
  const unbind = bindDbMetrics();
  return {
    forceFlush: () => provider.forceFlush(),
    shutdown: async () => {
      unbind();
      await provider.shutdown();
      metrics.disable();
    },
  };
}
