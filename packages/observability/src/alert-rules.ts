/**
 * Alert and metric rules (T-112). Plain data with no imports so infra (CDK) and the tests
 * share one definition. Every rule matches JSON log lines written by this package's logger:
 * `{ $.event = "<event>" }` is a CloudWatch Logs JSON metric filter pattern.
 */
export interface AlertRule {
  readonly id: string;
  readonly description: string;
  /** Value of the `event` field on the log line. */
  readonly event: string;
  /** Alarm when at least this many matching lines occur within `periodMinutes`. */
  readonly threshold: number;
  readonly periodMinutes: number;
  /** T-005 requirement this satisfies. */
  readonly source: string;
}

export const SECURITY_ALERTS: readonly AlertRule[] = [
  {
    id: 'authz-denial-spike',
    description: 'Authorization denials spiked',
    event: 'authz.denied',
    threshold: 20,
    periodMinutes: 5,
    source: 'T-005 S1',
  },
  {
    id: 'rls-violation',
    description: 'A row-level security violation was raised',
    event: 'rls.violation',
    threshold: 1,
    periodMinutes: 5,
    source: 'T-005 S1 [TM-DB]',
  },
  {
    id: 'never-llm-guard-hit',
    description: 'The LLM gateway blocked a never_llm field',
    event: 'guard.never_llm.hit',
    threshold: 1,
    periodMinutes: 5,
    source: 'T-005 S1 [TM-LLM-04]',
  },
  {
    id: 'real-employer-guard-block',
    description: 'The real-employer submission guard refused a submit',
    event: 'guard.real_employer.block',
    threshold: 1,
    periodMinutes: 5,
    source: 'T-005 S1',
  },
  {
    id: 'validation-bypass-rejected',
    description: 'A request tried to bypass server-side validation',
    event: 'validation.rejected_bypass',
    threshold: 5,
    periodMinutes: 5,
    source: 'T-005 S1',
  },
  {
    id: 'llm-cap-ceiling-hit',
    description: 'An LLM route or user hit its cap ceiling',
    event: 'llm.cap_ceiling',
    threshold: 1,
    periodMinutes: 15,
    source: 'T-005 S1 [AB-01]',
  },
];

/** Events that feed dashboards rather than alarms. */
export const METRIC_EVENTS = {
  llmCall: 'llm.call',
  queueDepth: 'queue.depth',
  transition: 'application.transition',
  /** One line per failed outbox delivery (T-711): topic, attempt, error code, trace id. */
  outboxFailed: 'outbox.failed',
  /** One line per outbox row that went dead (T-711); alarms at the first one. */
  outboxDead: 'outbox.dead',
  /** One line per scheduled job run (T-703): job (component), outcome, duration, error code. */
  schedulerRun: 'scheduler.run',
  /** The shared KV store (ADR-0027) failed a command; see apps/api/src/app.ts. */
  kvUnavailable: 'kv.unavailable',
  /** A model budget hold could not be settled (T-712); its spend may be missing from the day. */
  llmBudgetSettleFailed: 'llm.budget_settle_failed',
  /** T-714: the shared crawl budget did not answer; discovery fetches nothing (fail closed). */
  crawlBudgetUnavailable: 'crawl.budget_unavailable',
} as const;

/**
 * Missed-heartbeat alarm window for a scheduled job (T-703 AC 2): it fires when no run of the job
 * ended `ok` in two of its periods. CloudWatch periods are whole minutes up to a day, so a longer
 * cadence is counted in day-long periods.
 */
export function schedulerHeartbeat(everyMs: number): { periodMinutes: number; periods: number } {
  const periodMinutes = Math.min(Math.max(Math.ceil(everyMs / 60_000), 1), 24 * 60);
  return { periodMinutes, periods: Math.ceil((2 * everyMs) / (periodMinutes * 60_000)) };
}

/** An outbox row went dead: alarm on the first (T-711 AC 4); requeue from the admin console. */
export const OUTBOX_DEAD_ALARM_THRESHOLD = 1;

/** Share of the monthly budget the LLM may use, and the alarm point (burn) within a day. */
export const LLM_BUDGET_SHARE = 0.5;
export const QUEUE_STUCK_SECONDS = 900;
export const ERROR_RATE_THRESHOLD = 10;

export function metricFilterPattern(event: string): string {
  return `{ $.event = "${event}" }`;
}

/** Evaluates the one pattern shape above against a log line; used by tests as a stand-in for CloudWatch. */
export function matchesPattern(pattern: string, line: Record<string, unknown>): boolean {
  const m = /^\{ \$\.(\w+) = "([^"]+)" \}$/.exec(pattern);
  return m !== null && line[m[1] as string] === m[2];
}
