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
  /** Each scheduler task logs one per minute (T-703); alarms when none arrive. */
  schedulerCheck: 'scheduler.check',
  /** A registered scheduled job has not succeeded in two periods (T-703 AC 2). */
  schedulerStale: 'scheduler.stale',
  /** A task took over a worker slot nobody held and recovered its workflows (T-702); alarmed by rate. */
  workerSlotRecovered: 'worker.slot.recovered',
  /** A task lost its slot lease and stopped itself (T-702); alarms at the first one. */
  workerSlotLost: 'worker.slot.lost',
  /** A deployed service turned one of its scheduled jobs off for missing config (T-703). */
  schedulerDisabled: 'scheduler.disabled',
  /**
   * T-717: SES refused to send for a reason about our account or setup (paused, suspended, an
   * unverified sender), not about one message. Mail is held and retried; the first one alarms.
   */
  notifySenderUnavailable: 'notify.sender_unavailable',
  /**
   * T-956 part 6: the recovery job found an application left in `drafted` with nothing running
   * (one line per application and run, `outcome` says what it did). The first one alarms.
   */
  draftedStuck: 'applications.drafted_stuck',
  /** T-956: a preparation failed after its retries; the application went to review unprepared. */
  draftPrepareFailed: 'draft.prepare_failed',
  /** The shared KV store (ADR-0027) failed a command; see apps/api/src/app.ts. */
  kvUnavailable: 'kv.unavailable',
  /** A model budget hold could not be settled (T-712); its spend may be missing from the day. */
  llmBudgetSettleFailed: 'llm.budget_settle_failed',
  /** CO-24 (AB-06): another account holds this mailbox; `pair` is `<own kind>~<other kind>`. */
  emailReuse: 'email.reuse',
  /** T-714: the shared crawl budget did not answer; discovery fetches nothing (fail closed). */
  crawlBudgetUnavailable: 'crawl.budget_unavailable',
  /** T-953 D5: a terms review task has stayed open past 14 days (one line per task, from the weekly run). */
  termsTaskOverdue: 'terms_watch.task_overdue',
  /** T-950 §D3: a refresh found its board's lease taken over and wrote nothing (alarm in part 4). */
  crawlLeaseLost: 'crawl.lease_lost',
  /** T-950 §D5: a board was paused by a bot check or a robots.txt refusal (`lane`, `reason`). */
  crawlPaused: 'crawl.paused',
  /** T-950 §D5: a paused board answered cleanly at its review and resumed (`lane`). */
  crawlResumed: 'crawl.resumed',
  /** T-950 §D6: boards due now in a lane (`lane`, `count`), sampled once a minute per crawl task. */
  crawlLaneDueBacklog: 'crawl.lane.due_backlog',
  /** T-950 §D6: seconds the oldest due board of a lane has waited (`lane`, `ageSeconds`); drives scaling. */
  crawlLaneOldestDueAge: 'crawl.lane.oldest_due_age_s',
  /** T-950 §D6: one finished refresh in a lane (`lane`, `outcome`, `durationMs`). */
  crawlLaneRefreshes: 'crawl.lane.refreshes',
  /** T-950 §D6: a refresh ended at its lane's deadline (`lane`). */
  crawlLaneTimeouts: 'crawl.lane.timeouts',
  /** T-950 §D6: a refresh found its lease taken over (`lane`); the page alarm in part 4 divides by refreshes. */
  crawlLaneLeaseLost: 'crawl.lane.lease_lost',
  /** T-822: most of a board's listing was unreadable: the hiring system (`vendor`) changed its shape. */
  crawlBoardShapeFailed: 'crawl.board.shape_failed',
  /** T-822: postings of one refresh set aside because they could not be read (`vendor`, `count`). */
  crawlPostingsSetAside: 'crawl.postings.set_aside',
  /** T-822: postings of one refresh stored after a harmless repair (`vendor`, `count`). */
  crawlPostingsRepaired: 'crawl.postings.repaired',
  /** T-821 D9: details read and stored by one batch (`lane`, `vendor`, `count`). */
  crawlDetailRead: 'crawl.detail.read',
  /** T-821 D9: details a batch read for nothing: the listing changed or the lease was taken (`count`). */
  crawlDetailSuperseded: 'crawl.detail.superseded',
  /** T-821 D9: details given up after three unreadable answers (`vendor`, `count`). */
  crawlDetailGaveUp: 'crawl.detail.gave_up',
  /** T-821 D9: postings whose detail page is gone (`vendor`, `count`). */
  crawlDetailGone: 'crawl.detail.gone',
  /** T-821 D9: a batch the host's budget sent away to wait (`lane`, `vendor`). */
  crawlDetailDeferred: 'crawl.detail.deferred',
  /** T-821 D9: stored forms made unusable by a changed list entry (`vendor`, `count`). */
  crawlDetailBlockedChanged: 'crawl.detail.blocked_changed',
  /** T-821 D9: claimable details waiting in a lane (`lane`, `count`), sampled once a minute. */
  crawlDetailWaiting: 'crawl.detail.waiting',
  /** T-821 D9: seconds the oldest wanted detail has waited (`lane`, `ageSeconds`); over an hour is a ticket. */
  crawlDetailOldestWantedAge: 'crawl.detail.oldest_wanted_age_s',
  /** T-821 D9: seconds the oldest new posting's detail has waited (`ageSeconds`); over 7 days is a ticket. */
  crawlDetailOldestNewAge: 'crawl.detail.oldest_new_age_s',
  /** T-821 D9: seconds the oldest sweep detail has waited (`ageSeconds`); over 14 days is a ticket. */
  crawlDetailOldestSweepAge: 'crawl.detail.oldest_sweep_age_s',
  /** T-821 D9: an application has waited over an hour for its job's form to be read. */
  applicationsHeldFormReading: 'applications.held_form_reading',
  /** T-950 part 4: a backlog gauge sample failed and will be retried; the lanes keep running. */
  crawlLaneGaugeFailed: 'crawl.lane.gauge_failed',
  /** T-950 part 4: the most boards paused on one host (`count`, `host`); more than 50 is a ticket. */
  crawlPausedPerHost: 'crawl.paused_per_host',
  /** T-714 §6.4: a host's use of its hourly cap (`ratio`, 0..1) by `hostClass`, after each start. */
  crawlHostBudgetUsed: 'crawl.host.budget_used',
  /** T-961 D4: search rows the reconcile job repaired (`count`); a writer is missing its call. */
  jobSearchReconcileFixed: 'job_search.reconcile_fixed',
  /** T-713 section 6: open jobs waiting for the model, per pass; `level` is pending or basic. */
  enrichBacklog: 'enrich.backlog',
  /** T-713 section 6: a route's forecast daily spend (`forecastMicros`) and its share of the limit (`ratio`). */
  spendForecast: 'llm.route.spend_forecast',
  /** CO-20: per run and stream, seconds the oldest exported-eligible audit row has waited (0 when none). */
  auditExportLag: 'audit.export.lag',
  /** CO-20: an audit export run could not write an object or move its cursor. */
  auditExportFailed: 'audit.export.failed',
  /** CO-20: per stream, the number of UTC days on which the table holds more audit rows than were exported. */
  auditExportGap: 'audit.export.gap',
  /** T-959 D9: the health monitor closed automatic sending on one hiring system and route (`route`). */
  sendRouteClosed: 'send.route_closed',
  /** T-971 D6: one line per finder and outcome of the week (`component`, `outcome`, `count`). */
  sourceFinderWeekly: 'source_finder.weekly',
  /** T-971 D6: over half of a finder's boards of the last 90 days are dead, two weeks running (`component`, `ratio`); a ticket. */
  sourceFinderDeadShare: 'source_finder.dead_share_high',
  /** T-754 D16: filling was closed on one hiring system (`system`), by the monitor or an operator. */
  fillSwitchClosed: 'fill.switch_closed',
} as const;

/** CO-20: alarm when the audit export is this many seconds past its 15 minute window (3 runs missed). */
export const AUDIT_EXPORT_LAG_ALARM_SECONDS = 900;

/** T-713 section 6: alarm when a route's forecast stays above this share of its limit for 3 passes. */
/** CO-24: matches an hour holding more than this many reuse hits is probably an attack, not drift. */
export const EMAIL_REUSE_ALARM_PER_HOUR = 5;

export const SPEND_FORECAST_ALARM_RATIO = 0.8;

/**
 * The scheduler checks for stale jobs every minute in every worker task. When no check line
 * arrives for this many minutes, no scheduler is running anywhere (T-703 AC 2).
 */
export const SCHEDULER_CHECK_MISSING_MINUTES = 15;

/** Worker roles that run a scheduler; each has its own missing-check alarm (T-703). */
export const SCHEDULER_ROLES = ['general', 'privacy', 'gmail'] as const;

/** T-714 §6.4: alarm when a host class stays above this share of its hourly cap for 3 hours. */
export const CRAWL_BUDGET_USED_ALARM_RATIO = 0.8;

/** An outbox row went dead: alarm on the first (T-711 AC 4); requeue from the admin console. */
export const OUTBOX_DEAD_ALARM_THRESHOLD = 1;

/** Share of the monthly budget the LLM may use, and the alarm point (burn) within a day. */
export const LLM_BUDGET_SHARE = 0.5;
export const QUEUE_STUCK_SECONDS = 900;
/** T-959 part 3: an open send route held this long for want of its daily health check pages. */
export const SEND_ROUTE_HELD_HOURS = 24;
export const ERROR_RATE_THRESHOLD = 10;

export function metricFilterPattern(event: string): string {
  return `{ $.event = "${event}" }`;
}

/** Evaluates the one pattern shape above against a log line; used by tests as a stand-in for CloudWatch. */
export function matchesPattern(pattern: string, line: Record<string, unknown>): boolean {
  const m = /^\{ \$\.(\w+) = "([^"]+)" \}$/.exec(pattern);
  return m !== null && line[m[1] as string] === m[2];
}

/**
 * T-718: the namespace of the EMF metrics every process writes (packages/observability emf.ts).
 * Metric names are the instrument names; dimension names are the attribute names.
 */
export const EMF_NAMESPACE = 'Autopilot/App';

/** T-718 §4 (docs/runbooks/slo.md). The window is 30 days, rolling. */
export const SLO = {
  /** api.slo.requests: share of responses that are not 5xx. */
  availabilityTarget: 0.995,
  /** Below this many requests in a window the 5xx share counts as 0, so one error at night never pages. */
  availabilityMinRequests: 20,
  /** p95 of api.slo.duration, latency_class standard and llm, 3 of 5 one-minute periods. */
  latencyStandardMs: 800,
  latencyLlmMs: 20_000,
  /** p90 of review.ready.latency (seconds). Dashboard only; review-backlog-old alarms. */
  reviewReadyP90Seconds: 900,
  /** A minute is good when discovery.boards_fresh_ratio is at least this. */
  boardFreshGoodRatio: 0.9,
  boardFreshTarget: 0.95,
  /** A minute is good when outbox.oldest_pending_seconds is under this. */
  outboxGoodBelowSeconds: 300,
  outboxTarget: 0.99,
} as const;

/** T-718 §5.2: multi-window burn rates. Both windows must burn for the composite to fire. */
export const BURN_WINDOWS = [
  { severity: 'page', longMinutes: 60, shortMinutes: 5, burn: 14.4 },
  { severity: 'ticket', longMinutes: 360, shortMinutes: 30, burn: 6 },
] as const;

/** The ratio SLOs that get burn-rate composites. */
export const BURN_SLOS = ['availability', 'outbox', 'board-freshness'] as const;

/**
 * For a per-minute SLO, the bad minutes in `windowMinutes` at which `burn` is reached:
 * burn × (1 − target) × window, rounded up, at least 1. With a 5-minute window this is 1 of 5, so
 * one bad minute crosses the short threshold; the long window keeps the alarm from flapping
 * (condition 7).
 */
export function badMinutesAt(burn: number, target: number, windowMinutes: number): number {
  return Math.max(1, Math.ceil(Number((burn * (1 - target) * windowMinutes).toFixed(6))));
}

/**
 * T-824: how long the oldest job may wait at each step after the crawl before somebody looks, and
 * for how long that must last. 300,000 stored jobs are searchable within two hours, so `rules` and
 * `roles` together stay inside that; `model` follows the day's budget, so it gets a day.
 */
export const PROCESSING_LAG = {
  rules: { seconds: 3_600, minutes: 15 },
  roles: { seconds: 3_600, minutes: 15 },
  embed: { seconds: 2 * 3_600, minutes: 30 },
  model: { seconds: 24 * 3_600, minutes: 24 * 60 },
} as const;
export const PROCESSING_LAG_STAGES = Object.keys(PROCESSING_LAG) as (keyof typeof PROCESSING_LAG)[];

/** T-718 §5.1 threshold alarms on the EMF metrics. */
export const OPS_ALARMS = {
  outboxLagSeconds: 300,
  outboxLagMinutes: 3,
  snapshotMissingMinutes: 10,
  boardFreshMin: 0.9,
  boardFreshMinutes: 30,
  reviewBacklogSeconds: 3600,
  reviewBacklogMinutes: 15,
  /** T-860: one alarm when any staff queue kind holds an item past its promised time. */
  staffQueueOverdueMinutes: 10,
  workflowFailures: 10,
  workflowFailuresMinutes: 15,
  llmBudgetRefusals: 50,
  llmBudgetRefusalsMinutes: 60,
  /** T-863: one refusal for the visitors' pot means rules only for every visitor until midnight UTC. */
  guestPotMinutes: 5,
  /** T-1014: three boards in a day refuse our mail domain on their form. */
  mailDomainRefused: 3,
  mailDomainRefusedMinutes: 24 * 60,
  /** T-980 D6: a route or pot is at 70% of its day: one count in 5 minutes opens a ticket before anyone is refused. */
  llmBudgetNearLimit: 1,
  llmBudgetNearLimitMinutes: 5,
  /** T-716 scanner: 3 failed scan attempts (clamd or object store) in 15 minutes. */
  scanFailures: 3,
  scanFailuresMinutes: 15,
  /** T-716 scanner: clamd's signature database is older than a day (freshclam has stopped). */
  scannerSignatureStaleSeconds: 86_400,
  /** T-804: browsers report 25 or more CSP violations in each of three 5-minute periods. */
  cspViolations: 25,
  cspViolationsPeriodMinutes: 5,
  cspViolationsPeriods: 3,
  /** T-817: the web server answers 5% or more of its requests with an error, in 3 of 3 periods of 5 minutes, once it has 20 requests a period. */
  webErrorRate: 0.05,
  webErrorRateMinRequests: 20,
  webErrorRatePeriodMinutes: 5,
  webErrorRatePeriods: 3,
  /** T-817: targets (web and API) return 10 or more 5xx in each of 2 periods of 5 minutes. */
  target5xx: 10,
} as const;

/**
 * T-936 section 5: the phone's crash-free sessions SLO and its alarms, per platform. Crash-free is
 * `1 - js_fatal crashes / sessions`; below the minimum sessions a window counts as crash-free, so a
 * quiet night never pages on one crash.
 */
export const MOBILE_HEALTH = {
  platforms: ['ios', 'android'],
  /** docs/runbooks/slo.md: 99.5% crash-free sessions over 7 days, per platform. */
  crashFreeTarget: 0.995,
  /** mobile-crash-loop (page): under 97% over 30 minutes with at least 100 sessions. */
  crashLoopBelow: 0.97,
  crashLoopMinutes: 30,
  crashLoopMinSessions: 100,
  /** mobile-crash-free (ticket): under 99.5% over 24 hours with at least 500 sessions. */
  crashFreeMinutes: 24 * 60,
  crashFreeMinSessions: 500,
  /** mobile-cold-start (ticket): p95 over 4 s in 3 of 5 hours. */
  coldStartP95Ms: 4000,
  coldStartPeriodMinutes: 60,
  coldStartPeriods: 5,
  coldStartDatapoints: 3,
} as const;

/** The T-936 alarm ids, one per platform each: `mobile-crash-loop-ios` and so on. */
export const MOBILE_ALARM_IDS = [
  'mobile-crash-loop',
  'mobile-crash-free',
  'mobile-cold-start',
].flatMap((id) => MOBILE_HEALTH.platforms.map((p) => `${id}-${p}`));

/**
 * Every T-718 alarm id (the alarm name is `autopilot-<env>-<id>`). docs/runbooks/slo.md has a
 * line for each, and a test checks it.
 */
export const T718_ALARM_IDS = [
  'outbox-lag',
  'ops-snapshot-missing',
  'board-freshness-low',
  'review-backlog-old',
  'staff-queue-overdue',
  'staff-queue-due-soon',
  ...PROCESSING_LAG_STAGES.map((s) => `processing-lag-${s}`),
  'workflow-failures',
  'llm-refusals-high',
  'llm-budget-near-limit',
  'scan-failures',
  'scanner-signature-stale',
  'csp-violations-sustained',
  'web-error-rate',
  ...MOBILE_ALARM_IDS,
  'api-latency-standard',
  'api-latency-llm',
  ...BURN_SLOS.flatMap((slo) => BURN_WINDOWS.map((w) => `slo-${slo}-burn-${w.severity}`)),
] as const;

/**
 * The EMF dimension sets each alarm-read metric must publish (sorted names; `[]` is the total).
 * An alarm cannot sum dimensions, so it reads one of these exactly. The infra test checks every
 * alarm reads a listed set; the instrument tests check each instrument publishes its sets.
 */
export const EMF_DIMENSION_SETS: Readonly<Record<string, readonly (readonly string[])[]>> = {
  'api.slo.requests': [['status_class'], []],
  'api.slo.duration': [['latency_class']],
  'outbox.oldest_pending_seconds': [[]],
  'send_route.held_hours': [[]],
  'discovery.boards_fresh_ratio': [[]],
  'crawl.coverage_ratio': [['vendor']],
  'crawl.coverage_change': [['vendor']],
  'crawl.listed_change_ratio': [['vendor']],
  'crawl.freshness_ratio': [['vendor']],
  'crawl.searchable_ratio': [['vendor']],
  'crawl.closed_ratio': [['vendor']],
  'crawl.stale_hosts': [[]],
  'review.backlog_oldest_seconds': [[]],
  'staff.queue_overdue_kinds': [[]],
  'staff.queue_due_soon_kinds': [[]],
  'processing.oldest_waiting_seconds': [['stage']],
  'workflow.runs': [['outcome', 'workflow'], ['outcome']],
  'llm.calls': [['model', 'outcome'], ['outcome']],
  'start.model_refused': [['outcome']],
  'mail.address_refused': [['outcome']],
  'llm.budget.near_limit': [['scope'], []],
  'files.scans': [['outcome']],
  'scanner.signature_age_seconds': [[]],
  'web.csp.violations': [['csp_directive'], []],
  'web.requests': [[]],
  'web.request.errors': [['web_kind'], []],
  'mobile.sessions': [['platform']],
  'mobile.crashes': [['crash_kind', 'platform']],
  'mobile.cold_start': [['platform']],
};

/**
 * T-822: the hiring systems whose boards the crawl reads, as the `vendor` of
 * `crawl.board.shape_failed`. Infra builds one alarm for each (never one per board), and
 * apps/workers pins the list to the registered board connectors.
 */
export const CRAWL_SHAPE_VENDORS = [
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'recruitee',
  'workable',
  'teamtailor',
] as const;

/**
 * T-828 D3 and D5: the four crawl measures, their targets and alarm thresholds. The pass (apps/workers/src/crawl),
 * the page, the infra alarms and the runbook all read this one object. Alarms are tickets, not pages. Ratios are
 * 0 to 1. A system with fewer than `minBoards` active boards publishes no ratio (one board would move it by
 * 5 points). `jsonld` is the hiring system key of the career pages read through schema.org markup.
 */
export const CRAWL_MEASURES = {
  minBoards: 20,
  /** 1. coverage: of the postings the sites list, how many we hold. */
  coverage: { target: 0.98, alarmBelow: 0.95, alarmDropPoints: 0.03, periodMinutes: 60 },
  /** The sum of `listed` over boards read both now and a day ago, against that day: 20% under it alarms. */
  listedDrop: { alarmBelow: 0.8, periodMinutes: 60 },
  /** 2. freshness: share of active boards read well inside twice their cadence. */
  freshness: {
    target: 0.95,
    alarmBelow: 0.9,
    jsonldAlarmBelow: 0.75,
    periodMinutes: 60,
    periods: 2,
  },
  /** A host with at least `minBoards` active boards, fewer than half fresh. */
  staleHost: { minBoards: 5, alarmAt: 1, periodMinutes: 60, periods: 1 },
  /** 3. first seen to searchable: share of new postings findable within an hour, over 24 hours. */
  searchable: { target: 0.95, alarmBelow: 0.8, withinHours: 1, periodMinutes: 60, periods: 2 },
  /** 4. removed to closed: share of removed postings closed within 36 hours, over 24 hours. */
  closed: { target: 0.95, alarmBelow: 0.8, withinHours: 36, periodMinutes: 60, periods: 6 },
} as const;

/** The metric names the `crawl.measures` pass sets (all but `crawl.stale_hosts` carry `vendor`). */
export const CRAWL_MEASURE_METRICS = [
  'crawl.coverage_ratio',
  'crawl.coverage_change',
  'crawl.listed_change_ratio',
  'crawl.freshness_ratio',
  'crawl.searchable_ratio',
  'crawl.closed_ratio',
] as const;
export const CRAWL_STALE_HOSTS_METRIC = 'crawl.stale_hosts';

/** T-828: every crawl measure alarm id (the alarm name is `autopilot-<env>-<id>`); docs/runbooks/crawl.md has a line for each. */
export const CRAWL_ALARM_IDS: readonly string[] = [
  ...[...CRAWL_SHAPE_VENDORS, 'jsonld'].flatMap((v) =>
    ['coverage', 'coverage-drop', 'listed-drop', 'freshness', 'searchable', 'closed'].map(
      (k) => `crawl-${k}-${v}`,
    ),
  ),
  'crawl-stale-host',
];
