/** The gate's one log line, which CloudWatch also reads as a metric (embedded metric format). */
export const GATE_NAMESPACE = 'Autopilot/JobMail';
export const GATE_METRIC = 'GateVerdict';

export const gateMetric = (
  line: Record<string, unknown>,
  now: number,
): Record<string, unknown> => ({
  ...line,
  [GATE_METRIC]: 1,
  _aws: {
    Timestamp: now,
    CloudWatchMetrics: [
      {
        Namespace: GATE_NAMESPACE,
        Dimensions: [['reason']],
        Metrics: [{ Name: GATE_METRIC, Unit: 'Count' }],
      },
    ],
  },
});
