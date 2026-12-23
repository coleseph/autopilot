/**
 * CloudWatch Embedded Metric Format exporter (T-718 D1). Each export writes one JSON line per data
 * point to stdout. The awslogs driver ships it and CloudWatch extracts the metric, so there is no
 * collector, no metric filter and no PutMetricData permission. Delta temporality: a counter line
 * carries the count of its interval.
 *
 * Format (https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Embedded_Metric_Format_Specification.html):
 * `{"_aws":{"Timestamp":ms,"CloudWatchMetrics":[{"Namespace","Dimensions":[[...]],"Metrics":[{"Name","Unit"}]}]}, <dims>, <name>: value}`.
 * A histogram's value is `{"Values":[...],"Counts":[...]}`, one entry per non-empty bucket at its
 * upper bound; the overflow bucket uses the observed max, never Infinity (condition 5).
 */
import { ExportResultCode, type ExportResult } from '@opentelemetry/core';
import {
  AggregationTemporality,
  DataPointType,
  type Histogram,
  type MetricData,
  type PushMetricExporter,
  type ResourceMetrics,
} from '@opentelemetry/sdk-metrics';
import { metricRollups } from './metrics.js';

export const DEFAULT_METRIC_NAMESPACE = 'Autopilot/App';

const UNITS: Readonly<Record<string, string>> = {
  ms: 'Milliseconds',
  s: 'Seconds',
  '1': 'Count',
};

export interface EmfExporterOptions {
  readonly namespace?: string;
  /** Receives one EMF JSON document per call, without a newline. Default: a stdout line. */
  readonly write?: (line: string) => void;
}

type EmfValue = number | { readonly Values: number[]; readonly Counts: number[] };

const hrMs = (t: readonly [number, number]): number => t[0] * 1000 + Math.floor(t[1] / 1e6);

interface Point {
  readonly attributes: Readonly<Record<string, unknown>>;
  readonly endTime: readonly [number, number];
}

/** A histogram point's EMF value: one entry per non-empty bucket. */
function histogramValue(h: Histogram): EmfValue | null {
  const { boundaries, counts } = h.buckets;
  const values: number[] = [];
  const kept: number[] = [];
  counts.forEach((count, i) => {
    if (count <= 0) return;
    // The overflow bucket has no upper bound: its observed max stands in (condition 5).
    const upper = i < boundaries.length ? boundaries[i] : (h.max ?? boundaries.at(-1));
    values.push(upper ?? 0);
    kept.push(count);
  });
  return values.length > 0 ? { Values: values, Counts: kept } : null;
}

function line(
  namespace: string,
  name: string,
  unit: string,
  point: Point,
  value: EmfValue,
): string {
  const dims: Record<string, string> = {};
  for (const [k, v] of Object.entries(point.attributes)) if (typeof v === 'string') dims[k] = v;
  return JSON.stringify({
    _aws: {
      Timestamp: hrMs(point.endTime),
      CloudWatchMetrics: [
        {
          Namespace: namespace,
          Dimensions: [Object.keys(dims).sort(), ...metricRollups(name).map((r) => [...r])],
          Metrics: [{ Name: name, Unit: unit }],
        },
      ],
    },
    ...dims,
    [name]: value,
  });
}

/** The EMF documents for one metric (exported for tests). */
export function emfLines(metric: MetricData, namespace: string): string[] {
  const unit = UNITS[metric.descriptor.unit] ?? 'None';
  const name = metric.descriptor.name;
  const out: string[] = [];
  if (metric.dataPointType === DataPointType.HISTOGRAM) {
    for (const point of metric.dataPoints) {
      const value = histogramValue(point.value);
      if (value !== null) out.push(line(namespace, name, unit, point, value));
    }
  } else if (
    metric.dataPointType === DataPointType.SUM ||
    metric.dataPointType === DataPointType.GAUGE
  ) {
    for (const point of metric.dataPoints)
      if (Number.isFinite(point.value)) out.push(line(namespace, name, unit, point, point.value));
  }
  return out;
}

export class EmfMetricExporter implements PushMetricExporter {
  private readonly namespace: string;
  private readonly write: (line: string) => void;
  private stopped = false;

  constructor(options: EmfExporterOptions = {}) {
    this.namespace = options.namespace ?? DEFAULT_METRIC_NAMESPACE;
    this.write =
      options.write ??
      ((line) => {
        process.stdout.write(`${line}\n`);
      });
  }

  export(metrics: ResourceMetrics, done: (result: ExportResult) => void): void {
    if (this.stopped) {
      done({ code: ExportResultCode.FAILED });
      return;
    }
    try {
      for (const scope of metrics.scopeMetrics)
        for (const metric of scope.metrics)
          for (const line of emfLines(metric, this.namespace)) this.write(line);
      done({ code: ExportResultCode.SUCCESS });
    } catch (error) {
      done({ code: ExportResultCode.FAILED, error: error as Error });
    }
  }

  selectAggregationTemporality(): AggregationTemporality {
    return AggregationTemporality.DELTA;
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    this.stopped = true;
    return Promise.resolve();
  }
}
