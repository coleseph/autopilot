/**
 * The gateway: the single function every AI feature calls (doc 04 section 8).
 *
 * run(route, ctx, input):
 *   1. strict-validate input against the route's declared fields (unknown keys rejected)
 *   2. a visitor's call only on a guest route, with their notice recorded (T-863); user-less calls only for all-S0 routes; a call with a user needs that user's AI consent (T-924)
 *   3. response cache lookup (shared only for all-S0 routes, otherwise keyed by user)
 *   4. budget hold for the worst-case cost (atomic across processes with the database store);
 *      fail closed; over-budget writes a ledger row. The hold is settled with the real cost, or
 *      released, after the call, in its own short step (never across the model call)
 *   5. render prompt (untrusted fields delimited), call the transport through the overload
 *      breaker and the concurrency limit, retrying only retryable error classes (resilience.ts)
 *   6. refusal / truncation / schema checks, each a typed error with a ledger row
 *   7. ledger row with tokens and cost; cache store
 */
import { currentOrigin, newTraceId, type Logger } from '@autopilot/observability';
import {
  DEFAULT_LIMITS,
  createMemoryBudget,
  createMemoryRouteSpend,
  routeShare,
  userLimitFor,
  type BudgetHold,
  type BudgetLimits,
  type BudgetStore,
  type UserLimitsPort,
  type RouteSpendCounter,
} from './budget.js';
import type { ActiveUsersPort } from './active-users.js';
import { limitsForRoute } from './route-limits.js';
import { noteNearLimit } from './near-limit.js';
import { potLimits } from './pots.js';
import { cacheKey, type ResponseCache } from './cache.js';
import { requireConsent, type ConsentPort } from './consent.js';
import { LlmGatewayError, type LlmErrorCode } from './errors.js';
import type { LedgerOutcome, LedgerStore } from './ledger.js';
import { costOf, estimateTokens, worstCaseMicros, type TokenUsage } from './models.js';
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
import {
  GUEST_RETRY,
  guestPortsFor,
  requireNotice,
  reserveGuest,
  type GuestPorts,
  type GuestSubject,
} from './guest.js';
import { recordCall } from './metrics.js';
import type { ModelTransport, TransportRequest, TransportResponse } from './transport.js';
import { createDelimiter } from './untrusted.js';
import { fixtureKeyFor } from './fixture-key.js';
import { ZERO, checkResponse, closeBudgetHold, type Runtime } from './gateway-runtime.js';
import {
  cancelBatch,
  collectBatch,
  submitBatch,
  type BatchCollection,
  type BatchHandle,
  type BatchInput,
  type BatchSubmission,
} from './batch.js';

export { fixtureKeyFor };

export interface GatewayDeps {
  readonly transport: ModelTransport;
  /**
   * Consent to AI data use (T-924), required: a call with a `userId` is refused unless the user
   * granted at the current version. Production passes `createDbConsent`; tests pass the doubles in
   * `./testing`.
   */
  readonly consent: ConsentPort;
  /**
   * Visitors without an account (T-863): their notice record, their budget and their places. Without
   * it every guest route is refused, so only the API process, which passes it, can serve one.
   */
  readonly guests?: GuestPorts;
  readonly ledger: LedgerStore;
  readonly limits?: BudgetLimits;
  /**
   * A user's limits from the plan, per share (T-980 D2). Production passes `createPlanLimits`.
   * Absent: `limits.userDailyMicros` holds for both shares.
   */
  readonly userLimits?: UserLimitsPort;
  /**
   * The absolute daily ceiling in USD (T-980 D4, config `LLM_DAILY_CEILING_USD`), cut into pots.
   * Absent: no pots (tests and tools). Production passes it, and the process refuses to start
   * without it when the live transport is on.
   */
  readonly ceilingUsd?: number;
  /** Route limits follow this number of active people (T-980 D5). Absent: 0, so each route's base. */
  readonly activeUsers?: ActiveUsersPort;
  /**
   * Budget holds (T-712). Defaults to an in-process store over the ledger and `routeSpend`;
   * production passes `createDbBudget` so every process shares one atomic budget.
   */
  readonly budget?: BudgetStore;
  /** Route spend for the default in-process budget store only. */
  readonly routeSpend?: RouteSpendCounter;
  readonly cache?: ResponseCache;
  /** Current trace id; defaults to the origin in scope and throws without one (T-805). */
  readonly traceId?: () => string;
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

/** Whose call it is: a user's (or no one's), or a visitor's. Never both. */
export type CallContext =
  | {
      /** The user whose data is in the input; null only for routes whose inputs are all S0. */
      readonly userId: string | null;
      readonly guest?: undefined;
    }
  | { readonly guest: GuestSubject; readonly userId?: undefined };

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

/** Backlog work at half price (T-713): all-S0 batchable routes only. See batch.ts. */
export interface BatchGateway {
  submitBatch<O>(route: LlmRoute<O>, items: readonly BatchInput[]): Promise<BatchSubmission<O>>;
  collectBatch<O>(route: LlmRoute<O>, handle: BatchHandle): Promise<BatchCollection<O>>;
  cancelBatch(route: LlmRoute<unknown>, handle: BatchHandle): Promise<'settled' | 'pending'>;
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
  /** Set for a visitor's call: the ports that take the place of the user's. */
  readonly guests: GuestPorts | null;
}

const userOf = (ctx: CallContext): string | null => ctx.userId ?? null;

async function writeLedger<O>(
  call: Call<O>,
  outcome: LedgerOutcome,
  usage: TokenUsage,
  cost: number,
): Promise<void> {
  recordCall(call.route.model, outcome, Math.max(0, call.rt.now().getTime() - call.startedMs));
  await call.rt.ledger.record({
    userId: userOf(call.ctx),
    ...(call.guests === null ? {} : { guest: true as const }),
    route: call.route.name,
    model: call.route.model,
    effort: call.route.effort,
    inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    costUsdMicros: cost,
    promptVersion: call.route.prompt.version,
    cacheHit: outcome === 'cache_hit',
    outcome,
    // A visitor's row gets an id of its own: the request's id is in the access log beside the address.
    traceId: call.guests === null ? call.rt.traceId() : newTraceId(),
    transport: call.rt.transport.kind,
  });
}

/** Records the failed call (with any tokens it spent) and throws the typed error. */
async function fail<O>(
  call: Call<O>,
  outcome: LedgerOutcome,
  err: LlmGatewayError,
  usage?: TokenUsage,
): Promise<never> {
  const cost = usage === undefined ? 0 : costOf(call.rt.transport.kind, call.route.model, usage);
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
  await closeBudgetHold(call.rt, call.route.name, hold, cost, call.guests?.budget);
}

async function reserveBudget<O>(call: Call<O>, request: TransportRequest): Promise<void> {
  const { route, rt } = call;
  const worst = worstCaseMicros(
    route.model,
    estimateTokens(request.system) + estimateTokens(request.user),
    route.maxTokens,
  );
  if (call.ctx.guest !== undefined && call.guests !== null) {
    call.hold = await reserveGuest(call.guests.budget, route, call.ctx.guest, worst);
    return;
  }
  let decision;
  try {
    const share = routeShare(route.name);
    // A plan that cannot be read fails closed here, as any unreadable budget state does.
    const userLimitMicros =
      userOf(call.ctx) !== null && rt.userLimits !== undefined
        ? userLimitFor(await rt.userLimits.forUser(userOf(call.ctx) as string), share)
        : rt.limits.userDailyMicros;
    const lim = await limitsForRoute(rt, route.name);
    decision = await rt.budget.reserve({
      userId: userOf(call.ctx),
      route: route.name,
      worstMicros: worst,
      share,
      userLimitMicros,
      ...lim,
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
    // Route, pot or open batches: the product's limit, not the person's (T-980 D8).
    const mine = decision.denied === 'user';
    const err = new LlmGatewayError(
      'over_budget',
      `${mine ? 'user daily' : 'route daily'} budget exceeded`,
      route.name,
      { limit: mine ? 'user' : 'product' },
    );
    return fail(call, 'over_budget', err);
  }
  call.hold = decision.hold;
  noteNearLimit(rt.logger, rt.now(), route.name, routeShare(route.name), decision);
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
    const response = await (call.guests?.limiter ?? rt.limiter).run(
      () => rt.transport.send(request),
      route.name,
    );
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
      const policy = call.guests === null ? call.rt.retry : GUEST_RETRY;
      const wait = retryDelay(policy, e, n, call.rt.random);
      if (wait === null) return fail(call, LEDGER_FOR[e.code] ?? 'transport_failed', e);
      await call.rt.sleep(wait);
    }
  }
}

async function parseOutput<O>(call: Call<O>, response: TransportResponse): Promise<O> {
  const checked = checkResponse(call.route, response);
  if (checked.ok) return checked.output;
  return fail(
    call,
    checked.outcome,
    new LlmGatewayError(checked.code, checked.message, call.route.name),
    response.usage,
  );
}

function prepare<O>(rt: Runtime, route: LlmRoute<O>, ctx: CallContext, raw: unknown): Call<O> {
  const parsed = route.input.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues.map((i) => i.path.join('.') || i.code).join(', ');
    throw new LlmGatewayError('input_invalid', `input rejected (${where})`, route.name);
  }
  const guests = guestPortsFor(rt.guests, route, ctx);
  if (guests === null && userOf(ctx) === null && !route.allS0) {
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
    guests,
  };
}

function scopedCacheKey<O>(call: Call<O>): string | null {
  if (call.rt.cache === undefined || call.route.cache === 'none') return null;
  if (call.route.cache === 'shared') return cacheKey(call.fixtureKey, 'shared');
  const userId = userOf(call.ctx);
  return userId === null ? null : cacheKey(call.fixtureKey, { userId });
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
    input: call.input,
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
  const cost = costOf(call.rt.transport.kind, call.route.model, response.usage);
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

export function createGateway(deps: GatewayDeps): Gateway & BatchGateway {
  const rt: Runtime = {
    transport: deps.transport,
    guests: deps.guests,
    ledger: deps.ledger,
    limits: deps.limits ?? DEFAULT_LIMITS,
    userLimits: deps.userLimits,
    pots: deps.ceilingUsd === undefined ? undefined : potLimits(deps.ceilingUsd),
    activeUsers: deps.activeUsers,
    budget:
      deps.budget ??
      createMemoryBudget({
        userSpent: (userId, since) => deps.ledger.userSpendSince(userId, since),
        routeSpend: deps.routeSpend ?? createMemoryRouteSpend(),
      }),
    cache: deps.cache,
    traceId: deps.traceId ?? (() => currentOrigin().traceId),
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
    run: async (route, ctx, input) => {
      const call = prepare(rt, route, ctx, input);
      // After the input and user-less checks, before the cache, the budget and the transport.
      const userId = userOf(ctx);
      if (userId !== null) await requireConsent(deps.consent, userId, route.name);
      if (ctx.guest !== undefined && call.guests !== null)
        await requireNotice(call.guests.notice, route, ctx.guest);
      return execute(call);
    },
    submitBatch: (route, items) => submitBatch(rt, route, items),
    collectBatch: (route, handle) => collectBatch(rt, route, handle),
    cancelBatch: (route, handle) => cancelBatch(rt, route, handle),
  };
}
