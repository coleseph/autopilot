/**
 * Metric instruments (T-718 design sections 2 and 3). Call sites use the OpenTelemetry metrics API
 * only through `defineCounter`, `defineHistogram` and `defineGauge`: each instrument declares the
 * attributes it takes (from the closed list `METRIC_ATTRIBUTES`) and, when it has an `outcome`,
 * its outcome tokens. Every attribute value is checked against its domain at record time. An
 * attribute or value outside the list throws in dev and test and is dropped (and counted) in
 * staging and prod, so an id, an email, a raw path or free text never becomes a dimension (D2, D3).
 *
 * Without a MeterProvider (tests, `METRICS_EXPORT=none`) the API is a no-op; `initMetrics` in
 * init.ts installs one. Instruments bind lazily, so a module-level `define*` before init works.
 */
import {
  CLIENT_ASSERTION_REJECT_REASONS,
  CLIENT_CRASH_KINDS,
  CLIENT_EVENT_NAMES,
  CLIENT_PLATFORMS,
  CSP_DIRECTIVES,
  MOBILE_APP_RELEASES,
  MOBILE_SCREENS,
  screenMetricKey,
  ERROR_CODES,
  OUTBOX_TOPICS,
  routes,
  SCHEDULED_JOBS,
} from '@autopilot/contracts';
import { metrics, type Attributes, type Meter } from '@opentelemetry/api';
import { CRAWL_SHAPE_VENDORS } from './alert-rules.js';

type Domain =
  | { readonly kind: 'enum'; readonly values: ReadonlySet<string>; readonly fallback?: string }
  | { readonly kind: 'pattern'; readonly re: RegExp }
  | { readonly kind: 'outcome' };

const oneOf = (values: readonly string[], fallback?: string): Domain => ({
  kind: 'enum',
  values: new Set(values),
  ...(fallback === undefined ? {} : { fallback }),
});

/** The route attribute for a request that matched no contract route (Fastify's 404). */
export const UNMATCHED_ROUTE = 'unmatched';

/**
 * Every attribute an instrument may carry, with its value domain (design section 2.3). A value
 * outside an enum with a fallback is mapped to the fallback (`route` → `unmatched`, `error_code`
 * → `other`), so a caller's raw string never reaches a dimension (condition 6).
 */
export const METRIC_ATTRIBUTES = Object.freeze({
  route: oneOf([...Object.keys(routes), UNMATCHED_ROUTE], UNMATCHED_ROUTE),
  method: oneOf(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  /** `network` is a phone call that got no response (T-936 `call.failed` with status 0). */
  status_class: oneOf(['2xx', '3xx', '4xx', '5xx', 'network']),
  outcome: { kind: 'outcome' },
  topic: oneOf(OUTBOX_TOPICS),
  job: oneOf(Object.keys(SCHEDULED_JOBS)),
  /** Workflow names are code constants (`account.deletion`, `workflow.match_profile`). */
  workflow: { kind: 'pattern', re: /^[a-z][a-z0-9_.]{2,60}$/ },
  model: oneOf(['sonnet', 'opus']),
  error_code: oneOf([...ERROR_CODES, 'timeout', 'unknown', 'none'], 'other'),
  host_class: oneOf(['ats_api', 'company']),
  /** T-828: the hiring system a crawl measure is about (the connector catalogue and the career-page reader). */
  vendor: oneOf([...CRAWL_SHAPE_VENDORS, 'jsonld']),
  role: oneOf(['api', 'general', 'privacy', 'gmail', 'admin']),
  lane: oneOf(['review', 'auto']),
  /** CO-16 part 2: the closed scam signal codes of the automatic posting score. */
  scam_signal: oneOf([
    'payment_request',
    'off_platform_contact',
    'apply_host_mismatch',
    'pay_above_band',
    'free_mail_contact',
  ]),
  /** T-802: why the API ignored a client assertion (a closed list, never the header or the address). */
  assertion_reason: oneOf(CLIENT_ASSERTION_REJECT_REASONS),
  /** T-804: the CSP directive a browser reported as violated, with `_` for `-` (closed list, `other` for the rest). */
  csp_directive: oneOf(
    CSP_DIRECTIVES.map((d) => d.replaceAll('-', '_')),
    'other',
  ),
  /** T-980: what a model budget alarm names: a route's own limit or a pot of the day's ceiling. */
  scope: oneOf(['route', 'pot']),
  /** T-718 §4: the API latency SLO class; `standard` is every route outside the llm and upload classes. */
  latency_class: oneOf(['standard', 'llm']),
  /** T-817: what the web server was doing when a request failed. */
  web_kind: oneOf(['render', 'action', 'route', 'proxy'], 'other'),
  /** T-982: the hiring system of a saved form (`unknown` when none is saved or it does not parse). */
  ats: oneOf(['greenhouse', 'lever', 'ashby', 'autopilot', 'unknown'], 'unknown'),
  /** T-824: a step a stored job goes through (PROCESSING_STAGES in packages/db). */
  stage: oneOf(['rules', 'roles', 'embed', 'model']),
  /** T-936: the phone's platform, release, screen and crash kind (closed lists; other releases are `other`). */
  platform: oneOf(CLIENT_PLATFORMS),
  app_version: oneOf(MOBILE_APP_RELEASES, 'other'),
  screen: oneOf(MOBILE_SCREENS.map(screenMetricKey), 'other'),
  crash_kind: oneOf(CLIENT_CRASH_KINDS),
  /** T-936: a phone event's name (closed list), for the per-user quota's dropped count. */
  client_event: oneOf(CLIENT_EVENT_NAMES),
} satisfies Record<string, Domain>);
export type MetricAttribute = keyof typeof METRIC_ATTRIBUTES;

export class MetricAttributeError extends Error {
  override readonly name = 'MetricAttributeError';
}

let strict = !['staging', 'prod'].includes(process.env.ENV ?? '');
let dropped = 0;

/** Tests and process roots may set this; the default is strict outside staging and prod. */
export function setMetricsStrict(value: boolean): void {
  strict = value;
}
/** Data points dropped for a bad attribute since start (non-strict mode only). */
export function droppedMetricPoints(): number {
  return dropped;
}

export type MetricUnit = 'ms' | 's' | '1';

export interface InstrumentSpec<A extends MetricAttribute, O extends string> {
  readonly name: string;
  readonly description: string;
  readonly unit: MetricUnit;
  readonly attributes: readonly A[];
  /** Required when `attributes` has `outcome`: the only tokens this instrument accepts. */
  readonly outcomes?: readonly O[];
  /**
   * Extra EMF dimension sets, each a subset of `attributes` (`[]` is the total). CloudWatch then
   * also publishes the sum over the left-out attributes, which alarms need: an alarm cannot add up
   * dimension values itself (T-718 §5).
   */
  readonly rollups?: readonly (readonly A[])[];
}

/** Every declared attribute is required, so each instrument has one fixed dimension set. */
export type MetricAttrs<A extends MetricAttribute, O extends string> = {
  readonly [K in A]: K extends 'outcome' ? O : string;
};

const NAME = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;
const registered = new Set<string>();
const rollupsByName = new Map<string, readonly (readonly string[])[]>();

const dimensionsByName = new Map<string, readonly (readonly string[])[]>();

/** The extra dimension sets of an instrument, each sorted (the EMF exporter reads them). */
export function metricRollups(name: string): readonly (readonly string[])[] {
  return rollupsByName.get(name) ?? [];
}

/**
 * Every dimension set an instrument publishes (its attributes, then its rollups), each sorted;
 * undefined for a name never defined. Tests compare it with EMF_DIMENSION_SETS in alert-rules.ts,
 * so an alarm never reads a dimension set nothing publishes.
 */
export function metricDimensionSets(name: string): readonly (readonly string[])[] | undefined {
  return dimensionsByName.get(name);
}

function checkSpec<A extends MetricAttribute, O extends string>(spec: InstrumentSpec<A, O>): void {
  if (!NAME.test(spec.name)) throw new MetricAttributeError(`bad metric name ${spec.name}`);
  if (registered.has(spec.name))
    throw new MetricAttributeError(`metric ${spec.name} is defined twice`);
  for (const a of spec.attributes as readonly string[])
    if (!Object.hasOwn(METRIC_ATTRIBUTES, a))
      throw new MetricAttributeError(`metric ${spec.name}: attribute ${a} is not allowed`);
  const hasOutcome = (spec.attributes as readonly string[]).includes('outcome');
  if (hasOutcome !== (spec.outcomes !== undefined && spec.outcomes.length > 0))
    throw new MetricAttributeError(`metric ${spec.name}: outcome needs its token list`);
  for (const r of spec.rollups ?? [])
    for (const a of r as readonly string[])
      if (!(spec.attributes as readonly string[]).includes(a))
        throw new MetricAttributeError(
          `metric ${spec.name}: rollup attribute ${a} is not declared`,
        );
  registered.add(spec.name);
  dimensionsByName.set(spec.name, [
    [...(spec.attributes as readonly string[])].sort(),
    ...(spec.rollups ?? []).map((r) => [...(r as readonly string[])].sort()),
  ]);
  if (spec.rollups !== undefined)
    rollupsByName.set(
      spec.name,
      spec.rollups.map((r) => [...(r as readonly string[])].sort()),
    );
}

/** The attributes to record, or null when a value is outside its domain (strict mode throws). */
function clean<A extends MetricAttribute, O extends string>(
  spec: InstrumentSpec<A, O>,
  attrs: MetricAttrs<A, O> | undefined,
): Attributes | null {
  const given = (attrs ?? {}) as Readonly<Record<string, unknown>>;
  const out: Attributes = {};
  const fail = (why: string): null => {
    if (strict) throw new MetricAttributeError(`metric ${spec.name}: ${why}`);
    dropped += 1;
    return null;
  };
  for (const key of Object.keys(given))
    if (!(spec.attributes as readonly string[]).includes(key))
      return fail(`attribute ${key} is not declared`);
  for (const key of spec.attributes) {
    const value = given[key];
    if (typeof value !== 'string') return fail(`attribute ${key} is missing`);
    const domain: Domain = METRIC_ATTRIBUTES[key];
    if (domain.kind === 'outcome') {
      if (!(spec.outcomes as readonly string[] | undefined)?.includes(value))
        return fail(`outcome ${value} is not declared`);
      out[key] = value;
    } else if (domain.kind === 'pattern') {
      if (!domain.re.test(value) || value.length > 64) return fail(`bad ${key} value`);
      out[key] = value;
    } else if (domain.values.has(value)) {
      out[key] = value;
    } else if (domain.fallback !== undefined) {
      out[key] = domain.fallback;
    } else {
      return fail(`bad ${key} value`);
    }
  }
  return out;
}

/** Re-creates the instrument when the global meter changes (init, shutdown, tests). */
function lazy<T>(create: (meter: Meter) => T): () => T {
  let meter: Meter | undefined;
  let instrument: T | undefined;
  return () => {
    const current = metrics.getMeter('autopilot');
    if (current !== meter || instrument === undefined) {
      meter = current;
      instrument = create(current);
    }
    return instrument;
  };
}

export interface Counter<A extends MetricAttribute, O extends string> {
  add(value: number, attrs: MetricAttrs<A, O>): void;
}

export function defineCounter<A extends MetricAttribute, O extends string = never>(
  spec: InstrumentSpec<A, O>,
): Counter<A, O> {
  checkSpec(spec);
  const get = lazy((m) =>
    m.createCounter(spec.name, { description: spec.description, unit: spec.unit }),
  );
  return {
    add(value, attrs) {
      if (!Number.isFinite(value) || value < 0) return;
      const a = clean(spec, attrs);
      if (a !== null) get().add(value, a);
    },
  };
}

export interface Histogram<A extends MetricAttribute, O extends string> {
  record(value: number, attrs: MetricAttrs<A, O>): void;
}

/** Request duration buckets (design section 3.1), in ms. */
export const DURATION_BUCKETS_MS = Object.freeze([
  5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000,
]);

export function defineHistogram<A extends MetricAttribute, O extends string = never>(
  spec: InstrumentSpec<A, O> & { readonly boundaries: readonly number[] },
): Histogram<A, O> {
  checkSpec(spec);
  const get = lazy((m) =>
    m.createHistogram(spec.name, {
      description: spec.description,
      unit: spec.unit,
      advice: { explicitBucketBoundaries: [...spec.boundaries] },
    }),
  );
  return {
    record(value, attrs) {
      if (!Number.isFinite(value) || value < 0) return;
      const a = clean(spec, attrs);
      if (a !== null) get().record(value, a);
    },
  };
}

export interface Gauge<A extends MetricAttribute, O extends string> {
  /** Sets the value the next collection reports; it is reported every interval until changed. */
  set(value: number, attrs: MetricAttrs<A, O>): void;
}

export function defineGauge<A extends MetricAttribute, O extends string = never>(
  spec: InstrumentSpec<A, O> & {
    /**
     * A value older than this is no longer reported. For gauges one task sets on behalf of all
     * (the ops snapshot runs on whichever task holds its lease): without it, a task that set the
     * gauge once would keep reporting that stale value next to the fresh one.
     */
    readonly ttlMs?: number;
  },
  now: () => number = Date.now,
): Gauge<A, O> {
  checkSpec(spec);
  const last = new Map<string, { value: number; attrs: Attributes; at: number }>();
  const get = lazy((m) => {
    const gauge = m.createObservableGauge(spec.name, {
      description: spec.description,
      unit: spec.unit,
    });
    gauge.addCallback((result) => {
      const t = now();
      for (const [key, { value, attrs, at }] of last) {
        if (spec.ttlMs !== undefined && t - at > spec.ttlMs) last.delete(key);
        else result.observe(value, attrs);
      }
    });
    return gauge;
  });
  return {
    set(value, attrs) {
      if (!Number.isFinite(value)) return;
      const a = clean(spec, attrs);
      if (a === null) return;
      get();
      last.set(JSON.stringify(Object.entries(a).sort()), { value, attrs: a, at: now() });
    },
  };
}

/** Every instrument name defined so far (for the allow-list and cardinality tests). */
export function definedMetricNames(): readonly string[] {
  return [...registered].sort();
}

/** The `status_class` attribute for an HTTP status code. */
export function statusClass(status: number): '2xx' | '3xx' | '4xx' | '5xx' {
  if (status >= 500) return '5xx';
  if (status >= 400) return '4xx';
  if (status >= 300) return '3xx';
  return '2xx';
}
