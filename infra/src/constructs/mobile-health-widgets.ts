/**
 * T-936 §5: the phone's dashboard row. Crash-free sessions per platform (the SLO), cold start p50
 * and p95, slow screens by screen, and failed calls by route and status class. The metric names and
 * dimensions are the T-936 instruments in apps/api/src/client-events/record.ts.
 */
import { Duration } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import { EMF_NAMESPACE, MOBILE_HEALTH } from '@autopilot/observability/alert-rules';
import { emfMetric } from './slo-alarms.js';

const DAY = 24 * 60;
// Metric ids are per platform: CloudWatch refuses two graphs on one widget that share an id.

export function mobileHealthWidgets(): cw.IWidget[] {
  const crashFree = MOBILE_HEALTH.platforms.map(
    (platform) =>
      new cw.MathExpression({
        expression: `IF(s_${platform} > 0, 100 * (1 - FILL(c_${platform}, 0) / s_${platform}), 100)`,
        usingMetrics: {
          [`c_${platform}`]: emfMetric('mobile.crashes', {
            dims: { platform, crash_kind: 'js_fatal' },
            minutes: 60,
          }),
          [`s_${platform}`]: emfMetric('mobile.sessions', { dims: { platform }, minutes: 60 }),
        },
        period: Duration.hours(1),
        label: `${platform} crash-free %`,
      }),
  );
  const coldStart = MOBILE_HEALTH.platforms.flatMap((platform) =>
    (['p50', 'p95'] as const).map((statistic) =>
      emfMetric('mobile.cold_start', {
        dims: { platform },
        statistic,
        minutes: 60,
        label: `${platform} ${statistic}`,
      }),
    ),
  );
  const search = (dims: string, metric: string, label: string) =>
    new cw.MathExpression({
      expression: `SORT(SEARCH('{${EMF_NAMESPACE},${dims}} MetricName="${metric}"', 'Sum', 3600), SUM, DESC, 10)`,
      label,
      period: Duration.hours(1),
    });
  return [
    new cw.GraphWidget({
      title: 'Phone crash-free sessions (%, hourly)',
      left: crashFree,
      leftAnnotations: [{ value: MOBILE_HEALTH.crashFreeTarget * 100, label: 'SLO (7 days)' }],
      leftYAxis: { min: 90, max: 100 },
      width: 6,
    }),
    new cw.GraphWidget({
      title: 'Phone cold start (ms)',
      left: coldStart,
      leftAnnotations: [{ value: MOBILE_HEALTH.coldStartP95Ms, label: 'p95 alarm' }],
      width: 6,
    }),
    new cw.GraphWidget({
      title: 'Slow screens (top 10)',
      left: [search('platform,screen', 'mobile.screen_slow', '')],
      width: 6,
    }),
    new cw.GraphWidget({
      title: 'Failed phone calls by route and status (top 10)',
      left: [search('error_code,platform,route,status_class', 'mobile.call_failed', '')],
      width: 6,
    }),
    new cw.SingleValueWidget({
      title: 'Crash-free sessions, last 7 days (%)',
      metrics: MOBILE_HEALTH.platforms.map(
        (platform) =>
          new cw.MathExpression({
            expression: `IF(s_${platform} > 0, 100 * (1 - FILL(c_${platform}, 0) / s_${platform}), 100)`,
            usingMetrics: {
              [`c_${platform}`]: emfMetric('mobile.crashes', {
                dims: { platform, crash_kind: 'js_fatal' },
                minutes: 7 * DAY,
              }),
              [`s_${platform}`]: emfMetric('mobile.sessions', {
                dims: { platform },
                minutes: 7 * DAY,
              }),
            },
            period: Duration.days(7),
            label: platform,
          }),
      ),
      width: 24,
      height: 3,
    }),
  ];
}
