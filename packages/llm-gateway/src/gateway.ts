/**
 * The gateway: the single function every AI feature calls (doc 04 section 8).
 *
 * run(route, ctx, input):
 *   1. strict-validate input against the route's declared fields (unknown keys rejected)
 *   2. user-less calls only for all-S0 routes
 *   3. response cache lookup (shared only for all-S0 routes, otherwise keyed by user)
 *   4. budget hold for the worst-case cost (atomic across processes with the database store);
 *      fail closed; over-budget writes a ledger row. The hold is settled with the real cost, or
 *      released, after the call, in its own short step (never across the model call)
 *   5. render prompt (untrusted fields delimited), call the transport through the overload
 *      breaker and the concurrency limit, retrying only retryable error classes (resilience.ts)
 *   6. refusal / truncation / schema checks, each a typed error with a ledger row
 *   7. ledger row with tokens and cost; cache store
 */
import { col, currentTraceId, type Logger } from '@autopilot/observability';
import {
  DEFAULT_LIMITS,
  createMemoryBudget,
  createMemoryRouteSpend,
  routeLimit,
  type BudgetHold,
  type BudgetLimits,
  type BudgetStore,
  type RouteSpendCounter,
} from './budget.js';
import { cacheKey, type ResponseCache } from './cache.js';
import { hashOf } from './canonical.js';
import { LlmGatewayError, type LlmErrorCode } from './errors.js';
import type { LedgerOutcome, LedgerStore } from './ledger.js';
import { costMicros, estimateTokens, worstCaseMicros, type TokenUsage } from './models.js';
import type { LlmRoute } from './route.js';
import {
  DEFAULT_RETRY,
  createBreaker,
  createLimiter,
  retryDelay,
  type Breaker,
  type Limiter,
  type RetryPolicy,
} from './resilience.js';
import { recordCall } from './metrics.js';
import type { ModelTransport, TransportRequest, TransportResponse } from './transport.js';
import { createDelimiter } from './untrusted.js';

export interface GatewayDeps {
  readonly transport: ModelTransport;
  readonly ledger: LedgerStore;
  readonly limits?: BudgetLimits;
  /**
   * Budget holds (T-712). Defaults to an in-process store over the ledger and `routeSpend`;
   * production passes `createDbBudget` so every process shares one atomic budget.
   */
  readonly budget?: BudgetStore;
  /** Route spend for the default in-process budget store only. */
  readonly routeSpend?: RouteSpendCounter;
  readonly cache?: ResponseCache;
  /** Current trace id; defaults to T-105's `currentTraceId` (null outside a span). */
  readonly traceId?: () => string | null;
  readonly now?: () => Date;
  /** Provider failure handling (T-712). One gateway per process shares one breaker and limiter. */
  readonly retry?: RetryPolicy;
  readonly breaker?: Breaker;
  readonly limiter?: Limiter;
  /** Injected for tests; defaults to a real timer. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  /** Where a failed budget settle is reported (`llm.budget_settle_failed`, alarmed). */
  readonly logger?: Pick<Logger, 'warn' | 'error'>;
  /** Delay before the one background retry of a failed settle. Default 5 s. */
  readonly settleRetryMs?: number;
}

export interface CallContext {
  /** The user whose data is in the input; null only for routes whose inputs are all S0. */
  readonly userId: string | null;
}

export interface LlmResult<O> {
  readonly output: O;
  readonly cacheHit: boolean;
  readonly usage: TokenUsage;
  readonly costUsdMicros: number;
  readonly promptVersion: string;
}

export interface Gateway {
  run<O>(route: LlmRoute<O>, ctx: CallContext, input: unknown): Promise<LlmResult<O>>;
}

const ZERO: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

interface Runtime {
  readonly transport: ModelTransport;
  readonly ledger: LedgerStore;
  readonly limits: BudgetLimits;
  readonly budget: BudgetStore;
  readonly cache: ResponseCache | undefined;
  readonly traceId: () => string | null;
  readonly now: () => Date;
  readonly retry: RetryPolicy;
  readonly breaker: Breaker;
  readonly limiter: Limiter;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly logger: Pick<Logger, 'warn' | 'error'> | undefined;
  readonly settleRetryMs: number;
}

interface Call<O> {
  readonly rt: Runtime;
  readonly route: LlmRoute<O>;
  readonly ctx: CallContext;
  readonly input: Record<string, unknown>;
  readonly fixtureKey: string;
  /** The open budget hold, if any; cleared once it is settled or released. */
  hold: BudgetHold | null;
  /** When the call entered the gateway (rt.now), for `llm.call.duration`. */
  readonly startedMs: number;
}

export function fixtureKeyFor(route: LlmRoute<unknown>, input: Record<string, unknown>): string {
  return hashOf({
    route: route.name,
    prompt: route.prompt.hash,
    model: route.model,
    effort: route.effort,
    maxTokens: route.maxTokens,
    input,
  }).slice(0, 24);
}

async function writeLedger<O>(
  call: Call<O>,
  outcome: LedgerOutcome,
  usage: TokenUsage,
  cost: number,
): Promise<void> {
  recordCall(call.route.model, outcome, Math.max(0, call.rt.now().getTime() - call.startedMs));
  await call.rt.ledger.record({
    userId: call.ctx.userId,
    route: call.route.name,
    model: call.route.model,
    effort: call.route.effort,
    inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    costUsdMicros: cost,
    promptVersion: call.route.prompt.version,
    cacheHit: outcome === 'cache_hit',
    outcome,
    traceId: call.rt.traceId(),
  });
}

/** Records the failed call (with any tokens it spent) and throws the typed error. */
async function fail<O>(
  call: Call<O>,
  outcome: LedgerOutcome,
  err: LlmGatewayError,
  usage?: TokenUsage,
): Promise<never> {
  const cost = usage === undefined ? 0 : costMicros(call.route.model, usage);
  await closeHold(call, cost);
  await writeLedger(call, outcome, usage ?? ZERO, cost);
  throw err;
}

/**
 * Settles the open hold with what the call really cost (or releases it when it cost nothing).
 * The model call already happened, so a store error never fails the call. It is not silent
 * either: a hold that is never settled stops counting when it expires (15 minutes), and from
 * then on the day under-counts the real spend. So a failed settle is logged as
 * `llm.budget_settle_failed` (alarmed, see METRIC_EVENTS) and retried once in the background,
 * off the request path. A failed release only over-counts until expiry, so it is just logged.
 */
async function closeHold<O>(call: Call<O>, cost: number): Promise<void> {
  const hold = call.hold;
  if (hold === null) return;
  call.hold = null;
  const { rt, route } = call;
  if (cost <= 0) {
    try {
      await rt.budget.release(hold);
    } catch {
      rt.logger?.warn('budget release failed', {
        event: 'llm.budget_release_failed',
        route: route.name,
        cols: [col('llm_reservations.id', hold.id)],
      });
    }
    return;
  }
  const report = (attempt: number) =>
    rt.logger?.error('budget settle failed', {
      event: SETTLE_FAILED,
      route: route.name,
      attempt,
      cols: [col('llm_reservations.id', hold.id)],
    });
  try {
    await rt.budget.settle(hold, cost);
  } catch {
    report(1);
    void rt
      .sleep(rt.settleRetryMs)
      .then(() => rt.budget.settle(hold, cost))
      .catch(() => report(2));
  }
}

const SETTLE_FAILED = 'llm.budget_settle_failed';

async function reserveBudget<O>(call: Call<O>, request: TransportRequest): Promise<void> {
  const { route, rt } = call;
  const worst = worstCaseMicros(
    route.model,
    estimateTokens(request.system) + estimateTokens(request.user),
    route.maxTokens,
  );
  let decision;
  try {
    decision = await rt.budget.reserve({
      userId: call.ctx.userId,
      route: route.name,
      worstMicros: worst,
      userLimitMicros: rt.limits.userDailyMicros,
      routeLimitMicros: routeLimit(rt.limits, route.name),
      at: rt.now(),
    });
  } catch (cause) {
    const err = new LlmGatewayError(
      'budget_unavailable',
      'budget state unreadable; refusing call',
      route.name,
      { cause },
    );
    return fail(call, 'budget_unavailable', err);
  }
  if (!decision.ok) {
    const which = decision.denied === 'user' ? 'user daily' : 'route daily';
    const err = new LlmGatewayError('over_budget', `${which} budget exceeded`, route.name);
    return fail(call, 'over_budget', err);
  }
  call.hold = decision.hold;
}

const LEDGER_FOR: Partial<Record<LlmErrorCode, LedgerOutcome>> = {
  replay_miss: 'replay_miss',
  rate_limited: 'rate_limited',
  overloaded: 'overloaded',
  transient: 'transient',
  permanent: 'permanent',
};

function asGatewayError(err: unknown, route: string): LlmGatewayError {
  return err instanceof LlmGatewayError
    ? err
    : new LlmGatewayError('transient', 'model call failed', route, { cause: err });
}

/** One provider call through the breaker and the concurrency limit. */
async function attempt<O>(call: Call<O>, request: TransportRequest): Promise<TransportResponse> {
  const { rt, route } = call;
  if (!rt.breaker.tryAcquire()) {
    const err = new LlmGatewayError(
      'budget_unavailable',
      'model provider overloaded; not calling it for now',
      route.name,
    );
    return fail(call, 'circuit_open', err);
  }
  try {
    const response = await rt.limiter.run(() => rt.transport.send(request), route.name);
    rt.breaker.record('ok');
    return response;
  } catch (err) {
    const e = asGatewayError(err, route.name);
    rt.breaker.record(e.code === 'overloaded' ? 'overloaded' : 'other');
    throw e;
  }
}

/**
 * Sends with retries for retryable classes only. A permanent error, an exhausted retry budget or a
 * Retry-After beyond the policy ends the call with one ledger row for the last error.
 */
async function send<O>(call: Call<O>, request: TransportRequest): Promise<TransportResponse> {
  for (let n = 1; ; n += 1) {
    try {
      return await attempt(call, request);
    } catch (err) {
      const e = asGatewayError(err, call.route.name);
      if (e.code === 'budget_unavailable' || e.code === 'over_budget') throw e; // ledger written
      const wait = retryDelay(call.rt.retry, e, n, call.rt.random);
      if (wait === null) return fail(call, LEDGER_FOR[e.code] ?? 'transport_failed', e);
      await call.rt.sleep(wait);
    }
  }
}

function parseOutput<O>(call: Call<O>, response: TransportResponse): Promise<O> {
  const name = call.route.name;
  const reject = (
    outcome: LedgerOutcome,
    code: 'refused' | 'truncated' | 'schema_invalid',
    msg: string,
  ) => fail(call, outcome, new LlmGatewayError(code, msg, name), response.usage);
  if (response.stopReason === 'refusal') {
    return reject(
      'refused',
      'refused',
      `model declined (${response.refusalCategory ?? 'uncategorised'})`,
    );
  }
  if (response.stopReason !== 'end_turn') {
    return reject('truncated', 'truncated', `model stopped: ${response.stopReason}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.text);
  } catch {
    return reject('schema_invalid', 'schema_invalid', 'reply is not JSON');
  }
  const result = call.route.output.safeParse(parsed);
  if (!result.success) {
    return reject('schema_invalid', 'schema_invalid', 'reply does not match the route schema');
  }
  return Promise.resolve(result.data);
}

function prepare<O>(rt: Runtime, route: LlmRoute<O>, ctx: CallContext, raw: unknown): Call<O> {
  const parsed = route.input.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues.map((i) => i.path.join('.') || i.code).join(', ');
    throw new LlmGatewayError('input_invalid', `input rejected (${where})`, route.name);
  }
  if (ctx.userId === null && !route.allS0) {
    throw new LlmGatewayError(
      'input_invalid',
      'a user-less call needs an all-S0 route',
      route.name,
    );
  }
  const input = parsed.data;
  return {
    rt,
    route,
    ctx,
    input,
    fixtureKey: fixtureKeyFor(route, input),
    hold: null,
    startedMs: rt.now().getTime(),
  };
}

function scopedCacheKey<O>(call: Call<O>): string | null {
  if (call.rt.cache === undefined || call.route.cache === 'none') return null;
  if (call.route.cache === 'shared') return cacheKey(call.fixtureKey, 'shared');
  return call.ctx.userId === null ? null : cacheKey(call.fixtureKey, { userId: call.ctx.userId });
}

function buildRequest<O>(call: Call<O>): TransportRequest {
  const { route } = call;
  return {
    route: route.name,
    model: route.model,
    effort: route.effort,
    maxTokens: route.maxTokens,
    system: route.system,
    user: route.render(call.input, createDelimiter()),
    outputJsonSchema: route.outputJsonSchema,
    fixtureKey: call.fixtureKey,
    promptVersion: route.prompt.version,
  };
}

async function fromCache<O>(call: Call<O>, key: string | null): Promise<LlmResult<O> | null> {
  if (key === null || call.rt.cache === undefined) return null;
  const hit = call.route.output.safeParse(await call.rt.cache.get(key));
  if (!hit.success) return null;
  await writeLedger(call, 'cache_hit', ZERO, 0);
  const version = call.route.prompt.version;
  return {
    output: hit.data,
    cacheHit: true,
    usage: ZERO,
    costUsdMicros: 0,
    promptVersion: version,
  };
}

async function execute<O>(call: Call<O>): Promise<LlmResult<O>> {
  const key = scopedCacheKey(call);
  const cached = await fromCache(call, key);
  if (cached !== null) return cached;
  const request = buildRequest(call);
  await reserveBudget(call, request);
  let response: TransportResponse;
  let output: O;
  try {
    response = await send(call, request);
    output = await parseOutput(call, response);
  } catch (err) {
    // Every typed failure has already closed the hold; this catches anything unexpected.
    await closeHold(call, 0);
    throw err;
  }
  const cost = costMicros(call.route.model, response.usage);
  await closeHold(call, cost);
  await writeLedger(call, 'ok', response.usage, cost);
  if (key !== null) await call.rt.cache?.set(key, output, { route: call.route.name });
  const version = call.route.prompt.version;
  return {
    output,
    cacheHit: false,
    usage: response.usage,
    costUsdMicros: cost,
    promptVersion: version,
  };
}

export function createGateway(deps: GatewayDeps): Gateway {
  const rt: Runtime = {
    transport: deps.transport,
    ledger: deps.ledger,
    limits: deps.limits ?? DEFAULT_LIMITS,
    budget:
      deps.budget ??
      createMemoryBudget({
        userSpent: (userId, since) => deps.ledger.userSpendSince(userId, since),
        routeSpend: deps.routeSpend ?? createMemoryRouteSpend(),
      }),
    cache: deps.cache,
    traceId: deps.traceId ?? currentTraceId,
    now: deps.now ?? (() => new Date()),
    retry: deps.retry ?? DEFAULT_RETRY,
    breaker: deps.breaker ?? createBreaker(),
    limiter: deps.limiter ?? createLimiter(),
    sleep:
      deps.sleep ??
      ((ms) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, ms);
        })),
    random: deps.random ?? Math.random,
    logger: deps.logger,
    settleRetryMs: deps.settleRetryMs ?? 5_000,
  };
  return {
    run: async (route, ctx, input) => execute(prepare(rt, route, ctx, input)),
  };
}
