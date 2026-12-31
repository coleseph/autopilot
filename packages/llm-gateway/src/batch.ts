/**
 * The batch transport of the gateway (T-713 part 3, docs/design/T-713.md section 5): backlog work
 * goes through the Message Batches API at half price, and nothing a user waits on ever does.
 *
 * Rules, all enforced here and not left to callers:
 *  - only routes that are `batchable` in the routing table, all-S0 and `cache: 'shared'` may be
 *    batched, because batches are not covered by zero data retention;
 *  - a batch takes ONE shared budget hold for the sum of its worst cases (at most 2 open per
 *    route, up to 26 h, see budget.ts); it is settled with the real, batch-priced cost on collect;
 *  - every item is validated exactly as `run` validates it, and every result passes the same
 *    refusal, truncation and schema checks, with one ledger row per item;
 *  - good results fill the shared response cache, so the next synchronous pass over the same
 *    input is a cache hit that costs nothing.
 *
 * Items are matched to results by their fixture key (the provider's custom id), never by a
 * caller key, so a result can only land on the exact input that was sent.
 */
import { limitsForRoute } from './route-limits.js';
import { BATCH_HOLD_HOURS, type BudgetHold } from './budget.js';
import { cacheKey } from './cache.js';
import { LlmGatewayError, type LlmErrorCode } from './errors.js';
import { ZERO, checkResponse, closeBudgetHold, type Runtime } from './gateway-runtime.js';
import type { LedgerOutcome } from './ledger.js';
import { costOf, estimateTokens, worstCaseMicros, type TokenUsage } from './models.js';
import type { LlmRoute } from './route.js';
import { ROUTING_TABLE, isRouteName } from './routing.js';
import type { BatchItem, BatchItemResult, TransportRequest } from './transport.js';
import { createDelimiter } from './untrusted.js';
import { fixtureKeyFor } from './fixture-key.js';

/** One batch holds at most this many requests (design: so one hold stays under the route day). */
export const MAX_BATCH_ITEMS = 2_000;

export interface BatchInput {
  /** The caller's own id for the item (a job id, say); never sent to the provider. */
  readonly key: string;
  readonly input: unknown;
}

/** What the caller stores to collect later: the provider's batch id and the budget hold id. */
export interface BatchHandle {
  readonly batchId: string;
  readonly holdId: string;
}

export interface BatchSubmission<O> {
  /** Null when every item was rejected or already cached, so nothing was sent. */
  readonly handle: BatchHandle | null;
  /** Items sent, with the fixture key their result will carry. */
  readonly submitted: readonly { readonly key: string; readonly fixtureKey: string }[];
  /** Items whose answer was already in the shared cache (no model call, no hold). */
  readonly cached: readonly {
    readonly key: string;
    readonly fixtureKey: string;
    readonly output: O;
  }[];
  /** Items that failed input validation; the reason names fields, never values. */
  readonly rejected: readonly { readonly key: string; readonly reason: string }[];
}

export type BatchItemOutcome<O> =
  | {
      readonly ok: true;
      readonly fixtureKey: string;
      readonly output: O;
      readonly costUsdMicros: number;
    }
  | {
      readonly ok: false;
      readonly fixtureKey: string;
      /** `refused`, `truncated`, `schema_invalid`, or `transient` for an errored, expired or cancelled item. */
      readonly code: LlmErrorCode;
      readonly costUsdMicros: number;
    };

export type BatchCollection<O> =
  | { readonly state: 'in_progress' }
  | {
      readonly state: 'ended';
      readonly results: readonly BatchItemOutcome<O>[];
      /** The summed batch-priced cost the hold was settled with. */
      readonly costUsdMicros: number;
    };

/** Whether a route may be batched at all. Also asserted over every route at start-up (tests). */
export function batchBlocker(route: LlmRoute<unknown>): string | null {
  if (!isRouteName(route.name) || !ROUTING_TABLE[route.name].batchable)
    return 'the routing table does not allow batching this route';
  if (!route.allS0)
    return 'a batch is not covered by zero data retention, so only all-S0 routes may use it';
  if (route.cache !== 'shared') return 'a batched route must use the shared response cache';
  return null;
}

function toError(err: unknown, route: string): LlmGatewayError {
  return err instanceof LlmGatewayError
    ? err
    : new LlmGatewayError('transient', 'batch call failed', route, { cause: err });
}

async function ledger(
  rt: Runtime,
  route: LlmRoute<unknown>,
  outcome: LedgerOutcome,
  usage: TokenUsage,
  cost: number,
): Promise<void> {
  await rt.ledger.record({
    userId: null,
    route: route.name,
    model: route.model,
    effort: route.effort,
    inputTokens: usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens,
    outputTokens: usage.outputTokens,
    costUsdMicros: cost,
    promptVersion: route.prompt.version,
    cacheHit: outcome === 'cache_hit',
    outcome,
    traceId: rt.traceId(),
    transport: rt.transport.kind,
  });
}

function requestFor<O>(
  route: LlmRoute<O>,
  input: Record<string, unknown>,
  key: string,
): TransportRequest {
  return {
    route: route.name,
    model: route.model,
    effort: route.effort,
    maxTokens: route.maxTokens,
    system: route.system,
    user: route.render(input, createDelimiter()),
    outputJsonSchema: route.outputJsonSchema,
    fixtureKey: key,
    promptVersion: route.prompt.version,
    input,
  };
}

function worstOf(route: LlmRoute<unknown>, requests: readonly TransportRequest[]): number {
  return requests.reduce(
    (sum, r) =>
      sum +
      worstCaseMicros(
        route.model,
        estimateTokens(r.system) + estimateTokens(r.user),
        route.maxTokens,
      ),
    0,
  );
}

async function reserveBatchHold<O>(
  rt: Runtime,
  route: LlmRoute<O>,
  worst: number,
): Promise<BudgetHold> {
  let decision;
  try {
    decision = await rt.budget.reserve({
      userId: null,
      route: route.name,
      worstMicros: worst,
      userLimitMicros: rt.limits.userDailyMicros,
      ...(await limitsForRoute(rt, route.name)),
      at: rt.now(),
      batch: true,
    });
  } catch (cause) {
    await ledger(rt, route, 'budget_unavailable', ZERO, 0);
    throw new LlmGatewayError(
      'budget_unavailable',
      'budget state unreadable; refusing batch',
      route.name,
      { cause },
    );
  }
  if (!decision.ok) {
    await ledger(rt, route, 'over_budget', ZERO, 0);
    const why =
      decision.denied === 'batches'
        ? `route already has the most open batches (hold lasts up to ${String(BATCH_HOLD_HOURS)} h)`
        : 'route daily budget exceeded';
    throw new LlmGatewayError('over_budget', why, route.name);
  }
  return decision.hold;
}

export async function submitBatch<O>(
  rt: Runtime,
  route: LlmRoute<O>,
  items: readonly BatchInput[],
): Promise<BatchSubmission<O>> {
  const blocker = batchBlocker(route);
  if (blocker !== null) throw new LlmGatewayError('input_invalid', blocker, route.name);
  const batch = rt.transport.batch;
  if (batch === undefined)
    throw new LlmGatewayError(
      'transport_failed',
      'this transport has no batch support',
      route.name,
    );
  if (items.length > MAX_BATCH_ITEMS)
    throw new LlmGatewayError(
      'input_invalid',
      `a batch holds at most ${String(MAX_BATCH_ITEMS)} items`,
      route.name,
    );

  const rejected: { key: string; reason: string }[] = [];
  const cached: { key: string; fixtureKey: string; output: O }[] = [];
  const submitted: { key: string; fixtureKey: string }[] = [];
  const requests = new Map<string, TransportRequest>();
  for (const item of items) {
    const parsed = route.input.safeParse(item.input);
    if (!parsed.success) {
      const where = parsed.error.issues.map((i) => i.path.join('.') || i.code).join(', ');
      rejected.push({ key: item.key, reason: `input rejected (${where})` });
      continue;
    }
    const fixtureKey = fixtureKeyFor(route, parsed.data);
    const hit = rt.cache
      ? route.output.safeParse(await rt.cache.get(cacheKey(fixtureKey, 'shared')))
      : null;
    if (hit?.success) {
      await ledger(rt, route, 'cache_hit', ZERO, 0);
      cached.push({ key: item.key, fixtureKey, output: hit.data });
      continue;
    }
    submitted.push({ key: item.key, fixtureKey });
    if (!requests.has(fixtureKey))
      requests.set(fixtureKey, requestFor(route, parsed.data, fixtureKey));
  }
  if (requests.size === 0) return { handle: null, submitted, cached, rejected };

  const sendItems: BatchItem[] = [...requests.entries()].map(([key, request]) => ({
    key,
    request,
  }));
  const hold = await reserveBatchHold(rt, route, worstOf(route, [...requests.values()]));
  try {
    const batchId = await batch.create(sendItems);
    return { handle: { batchId, holdId: hold.id }, submitted, cached, rejected };
  } catch (err) {
    const failure = toError(err, route.name);
    // Only a definite rejection may free the hold. A timeout, a reset or a 5xx can arrive after the
    // provider accepted the batch, which then runs and bills; settling at 0 would hide that spend.
    // Otherwise the hold stays open until it expires (bounded at 26 h) and the caller is told which.
    if (REJECTED_CODES.has(failure.code)) {
      await closeBudgetHold(rt, route.name, hold, 0);
      throw failure;
    }
    throw new LlmGatewayError(failure.code, failure.message, route.name, {
      cause: failure,
      ambiguousHoldId: hold.id,
    });
  }
}

/** Provider answers that mean the batch was not created (400-class and 429). */
const REJECTED_CODES: ReadonlySet<LlmErrorCode> = new Set(['permanent', 'rate_limited']);

const FAILED_ITEM_OUTCOME: Record<'errored' | 'expired' | 'canceled', LedgerOutcome> = {
  errored: 'transport_failed',
  expired: 'transport_failed',
  canceled: 'transport_failed',
};

async function settleItem<O>(
  rt: Runtime,
  route: LlmRoute<O>,
  r: BatchItemResult,
): Promise<BatchItemOutcome<O>> {
  if (r.kind !== 'succeeded') {
    await ledger(rt, route, FAILED_ITEM_OUTCOME[r.kind], ZERO, 0);
    return { ok: false, fixtureKey: r.key, code: 'transient', costUsdMicros: 0 };
  }
  const cost = costOf(rt.transport.kind, route.model, r.response.usage, { batch: true });
  const checked = checkResponse(route, r.response);
  if (!checked.ok) {
    await ledger(rt, route, checked.outcome, r.response.usage, cost);
    return { ok: false, fixtureKey: r.key, code: checked.code, costUsdMicros: cost };
  }
  await ledger(rt, route, 'ok', r.response.usage, cost);
  await rt.cache?.set(cacheKey(r.key, 'shared'), checked.output, { route: route.name });
  return { ok: true, fixtureKey: r.key, output: checked.output, costUsdMicros: cost };
}

/**
 * Polls once. Once the provider reports the batch ended, every result is checked and recorded and
 * the hold is settled with the summed batch-priced cost. A hold that already expired still settles
 * (the budget function matches state, not expiry). Collect an ended batch once: the settle is
 * idempotent, but a second collect would write the item ledger rows again.
 */
export async function collectBatch<O>(
  rt: Runtime,
  route: LlmRoute<O>,
  handle: BatchHandle,
): Promise<BatchCollection<O>> {
  const batch = rt.transport.batch;
  if (batch === undefined)
    throw new LlmGatewayError(
      'transport_failed',
      'this transport has no batch support',
      route.name,
    );
  let status;
  try {
    status = await batch.poll(handle.batchId);
  } catch (err) {
    throw toError(err, route.name);
  }
  if (status.state === 'in_progress') return { state: 'in_progress' };
  const results: BatchItemOutcome<O>[] = [];
  for (const r of status.results) results.push(await settleItem(rt, route, r));
  const total = results.reduce((sum, r) => sum + r.costUsdMicros, 0);
  await closeBudgetHold(rt, route.name, { id: handle.holdId, userId: null }, total);
  return { state: 'ended', results, costUsdMicros: total };
}

/**
 * Gives up on a batch that will not finish. Items the provider processed before the cancel are still
 * billed, so the hold is settled from the batch's own results, never at zero: cancel, then collect.
 * `settled` means the batch had ended and the hold now carries the real spend. `pending` means the
 * provider is still winding it down (`canceling`): the hold stays open and the caller asks again
 * later, or it expires on its own. A failed cancel or poll throws and leaves the hold open.
 */
export async function cancelBatch(
  rt: Runtime,
  route: LlmRoute<unknown>,
  handle: BatchHandle,
): Promise<'settled' | 'pending'> {
  try {
    await rt.transport.batch?.cancel(handle.batchId);
  } catch (err) {
    throw toError(err, route.name);
  }
  const after = await collectBatch(rt, route, handle);
  return after.state === 'ended' ? 'settled' : 'pending';
}
