/**
 * Pieces the single-call path (gateway.ts) and the batch path (batch.ts) share: the runtime
 * dependencies, closing a budget hold, and the refusal, truncation and schema checks on a model
 * response. Kept apart so neither imports the other.
 */
import { col, type Logger } from '@autopilot/observability';
import type { ActiveUsersPort } from './active-users.js';
import type { PotLimits } from './pots.js';
import type { BudgetLimits, BudgetHold, BudgetStore, UserLimitsPort } from './budget.js';
import type { ResponseCache } from './cache.js';
import type { LlmErrorCode } from './errors.js';
import type { GuestPorts } from './guest.js';
import type { LedgerOutcome, LedgerStore } from './ledger.js';
import type { TokenUsage } from './models.js';
import type { Breaker, Limiter, RetryPolicy } from './resilience.js';
import type { LlmRoute } from './route.js';
import type { ModelTransport, TransportResponse } from './transport.js';

export const ZERO: TokenUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

export interface Runtime {
  readonly transport: ModelTransport;
  readonly guests: GuestPorts | undefined;
  readonly ledger: LedgerStore;
  readonly limits: BudgetLimits;
  readonly userLimits: UserLimitsPort | undefined;
  /** The day's pots (T-980 D4); absent: no pots, and the route limit is the base. */
  readonly pots: PotLimits | undefined;
  readonly activeUsers: ActiveUsersPort | undefined;
  readonly budget: BudgetStore;
  readonly cache: ResponseCache | undefined;
  readonly traceId: () => string;
  readonly now: () => Date;
  readonly retry: RetryPolicy;
  readonly breaker: Breaker;
  readonly limiter: Limiter;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random: () => number;
  readonly logger: Pick<Logger, 'warn' | 'error'> | undefined;
  readonly settleRetryMs: number;
}

export const SETTLE_FAILED = 'llm.budget_settle_failed';

/**
 * Settles the hold with what the work really cost (or releases it when it cost nothing).
 * The model call already happened, so a store error never fails the call. It is not silent
 * either: a hold that is never settled stops counting when it expires, and from then on the day
 * under-counts the real spend. So a failed settle is logged as `llm.budget_settle_failed`
 * (alarmed, see METRIC_EVENTS) and retried once in the background, off the request path. A failed
 * release only over-counts until expiry, so it is just logged.
 */
export async function closeBudgetHold(
  rt: Runtime,
  route: string,
  hold: BudgetHold,
  cost: number,
  store: Pick<BudgetStore, 'settle' | 'release'> = rt.budget,
): Promise<void> {
  if (cost <= 0) {
    try {
      await store.release(hold);
    } catch {
      rt.logger?.warn('budget release failed', {
        event: 'llm.budget_release_failed',
        route,
        cols: [col('llm_reservations.id', hold.id)],
      });
    }
    return;
  }
  const report = (attempt: number) =>
    rt.logger?.error('budget settle failed', {
      event: SETTLE_FAILED,
      route,
      attempt,
      cols: [col('llm_reservations.id', hold.id)],
    });
  try {
    await store.settle(hold, cost);
  } catch {
    report(1);
    void rt
      .sleep(rt.settleRetryMs)
      .then(() => store.settle(hold, cost))
      .catch(() => report(2));
  }
}

export type Checked<O> =
  | { readonly ok: true; readonly output: O }
  | {
      readonly ok: false;
      readonly outcome: LedgerOutcome;
      readonly code: 'refused' | 'truncated' | 'schema_invalid';
      readonly message: string;
    };

/** The refusal, truncation and schema checks every model response passes, single call or batch. */
export function checkResponse<O>(route: LlmRoute<O>, response: TransportResponse): Checked<O> {
  const reject = (
    outcome: LedgerOutcome,
    code: 'refused' | 'truncated' | 'schema_invalid',
    message: string,
  ): Checked<O> => ({ ok: false, outcome, code, message });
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
  const result = route.output.safeParse(parsed);
  if (!result.success) {
    return reject('schema_invalid', 'schema_invalid', 'reply does not match the route schema');
  }
  return { ok: true, output: result.data };
}

export type { LlmErrorCode };
