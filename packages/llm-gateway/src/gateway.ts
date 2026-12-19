/**
 * The gateway: the single function every AI feature calls (doc 04 section 8).
 *
 * run(route, ctx, input):
 *   1. strict-validate input against the route's declared fields (unknown keys rejected)
 *   2. user-less calls only for all-S0 routes
 *   3. response cache lookup (shared only for all-S0 routes, otherwise keyed by user)
 *   4. budget check against the worst-case cost; fail closed; over-budget writes a ledger row
 *   5. render prompt (untrusted fields delimited), call the transport
 *   6. refusal / truncation / schema checks, each a typed error with a ledger row
 *   7. ledger row with tokens and cost; cache store
 */
import { currentTraceId } from '@autopilot/observability';
import {
  DEFAULT_LIMITS,
  createMemoryRouteSpend,
  routeLimit,
  utcDayStart,
  type BudgetLimits,
  type RouteSpendCounter,
} from './budget.js';
import { cacheKey, type ResponseCache } from './cache.js';
import { hashOf } from './canonical.js';
import { LlmGatewayError } from './errors.js';
import type { LedgerOutcome, LedgerStore } from './ledger.js';
import { costMicros, estimateTokens, worstCaseMicros, type TokenUsage } from './models.js';
import type { LlmRoute } from './route.js';
import type { ModelTransport, TransportRequest, TransportResponse } from './transport.js';
import { createDelimiter } from './untrusted.js';

export interface GatewayDeps {
  readonly transport: ModelTransport;
  readonly ledger: LedgerStore;
  readonly limits?: BudgetLimits;
  readonly routeSpend?: RouteSpendCounter;
  readonly cache?: ResponseCache;
  /** Current trace id; defaults to T-105's `currentTraceId` (null outside a span). */
  readonly traceId?: () => string | null;
  readonly now?: () => Date;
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
  readonly routeSpend: RouteSpendCounter;
  readonly cache: ResponseCache | undefined;
  readonly traceId: () => string | null;
  readonly now: () => Date;
}

interface Call<O> {
  readonly rt: Runtime;
  readonly route: LlmRoute<O>;
  readonly ctx: CallContext;
  readonly input: Record<string, unknown>;
  readonly fixtureKey: string;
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
  if (cost > 0) await call.rt.routeSpend.add(call.route.name, cost, call.rt.now());
  await writeLedger(call, outcome, usage ?? ZERO, cost);
  throw err;
}

async function readSpend<O>(call: Call<O>, since: Date): Promise<[number, number]> {
  try {
    const user =
      call.ctx.userId === null ? 0 : await call.rt.ledger.userSpendSince(call.ctx.userId, since);
    const route = await call.rt.routeSpend.spentSince(call.route.name, since);
    return [user, route];
  } catch (cause) {
    const err = new LlmGatewayError(
      'budget_unavailable',
      'budget state unreadable; refusing call',
      call.route.name,
      { cause },
    );
    return fail(call, 'budget_unavailable', err);
  }
}

async function checkBudget<O>(call: Call<O>, request: TransportRequest): Promise<void> {
  const { route, rt } = call;
  const worst = worstCaseMicros(
    route.model,
    estimateTokens(request.system) + estimateTokens(request.user),
    route.maxTokens,
  );
  const [userSpent, routeSpent] = await readSpend(call, utcDayStart(rt.now()));
  const userOver = call.ctx.userId !== null && userSpent + worst > rt.limits.userDailyMicros;
  const routeOver = routeSpent + worst > routeLimit(rt.limits, route.name);
  if (userOver || routeOver) {
    const which = userOver ? 'user daily' : 'route daily';
    const err = new LlmGatewayError('over_budget', `${which} budget exceeded`, route.name);
    await fail(call, 'over_budget', err);
  }
}

async function send<O>(call: Call<O>, request: TransportRequest): Promise<TransportResponse> {
  try {
    return await call.rt.transport.send(request);
  } catch (err) {
    const e =
      err instanceof LlmGatewayError
        ? err
        : new LlmGatewayError('transport_failed', 'model call failed', call.route.name, {
            cause: err,
          });
    return fail(call, e.code === 'replay_miss' ? 'replay_miss' : 'transport_failed', e);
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
  return { rt, route, ctx, input, fixtureKey: fixtureKeyFor(route, input) };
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
  await checkBudget(call, request);
  const response = await send(call, request);
  const output = await parseOutput(call, response);
  const cost = costMicros(call.route.model, response.usage);
  await call.rt.routeSpend.add(call.route.name, cost, call.rt.now());
  await writeLedger(call, 'ok', response.usage, cost);
  if (key !== null) await call.rt.cache?.set(key, output);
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
    routeSpend: deps.routeSpend ?? createMemoryRouteSpend(),
    cache: deps.cache,
    traceId: deps.traceId ?? currentTraceId,
    now: deps.now ?? (() => new Date()),
  };
  return {
    run: async (route, ctx, input) => execute(prepare(rt, route, ctx, input)),
  };
}
