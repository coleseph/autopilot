/**
 * What the web server imports from this package (T-817). The package index also loads the database
 * client and the process-level OpenTelemetry SDK, which a Next server bundle cannot take, so the
 * web gets the logger, the instruments and a small metrics start-up from here.
 */
import { metrics } from '@opentelemetry/api';
import { MeterProvider, PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { EmfMetricExporter } from './emf.js';
import type { MetricsHandle, MetricsExport } from './init.js';

export { createLogger, type Logger } from './logger.js';
export type { Counter, Histogram } from './metrics.js';
export {
  defineCounter,
  defineHistogram,
  DURATION_BUCKETS_MS,
  setMetricsStrict,
} from './metrics.js';

/** The web server's `initMetrics`: `emf` installs the provider, `none` leaves the instruments no-ops. */
export function initWebMetrics(mode: MetricsExport, intervalMs = 60_000): MetricsHandle {
  if (mode === 'none')
    return { forceFlush: () => Promise.resolve(), shutdown: () => Promise.resolve() };
  const provider = new MeterProvider({
    readers: [
      new PeriodicExportingMetricReader({
        exporter: new EmfMetricExporter(),
        exportIntervalMillis: intervalMs,
      }),
    ],
  });
  metrics.setGlobalMeterProvider(provider);
  return {
    forceFlush: () => provider.forceFlush(),
    shutdown: async () => {
      await provider.shutdown();
      metrics.disable();
    },
  };
}
