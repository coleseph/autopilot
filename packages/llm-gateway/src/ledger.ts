/**
 * The llm_calls ledger (doc 04 section 8). One row per gateway call, including calls that were
 * refused before reaching the model (over budget, guard hits) so spend and abuse are visible.
 * Rows carry no prompt or completion text.
 */
import type { Effort, ModelId } from './models.js';
import type { TransportKind } from './transport.js';

/** Embedding calls share the ledger; their model is not a chat model and they have no effort. */
export type LedgerModel = ModelId | 'voyage-4-lite';

export type LedgerOutcome =
  | 'ok'
  | 'cache_hit'
  | 'over_budget'
  | 'budget_unavailable'
  | 'refused'
  | 'truncated'
  | 'schema_invalid'
  | 'replay_miss'
  | 'transport_failed'
  | 'rate_limited'
  | 'overloaded'
  | 'transient'
  | 'permanent'
  /** Refused without calling the provider: the overload breaker was open. */
  | 'circuit_open';

export interface LedgerRow {
  readonly userId: string | null;
  /** A visitor without an account (T-863). The row says only that: no guest id and no address. */
  readonly guest?: true;
  readonly route: string;
  readonly model: LedgerModel;
  readonly effort: Effort | 'none';
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsdMicros: number;
  readonly promptVersion: string;
  readonly cacheHit: boolean;
  readonly outcome: LedgerOutcome;
  readonly traceId: string;
  /** Which transport answered; `scripted` rows come only from the system test and cost nothing. */
  readonly transport?: TransportKind;
}

export interface LedgerStore {
  record(row: LedgerRow): Promise<void>;
  /** Total cost_usd_micros for the user's rows created at or after `since`. */
  userSpendSince(userId: string, since: Date): Promise<number>;
}

export interface MemoryLedger extends LedgerStore {
  readonly rows: readonly (LedgerRow & { readonly at: Date })[];
}

export function createMemoryLedger(now: () => Date = () => new Date()): MemoryLedger {
  const rows: (LedgerRow & { at: Date })[] = [];
  return {
    rows,
    record(row) {
      rows.push({ ...row, at: now() });
      return Promise.resolve();
    },
    userSpendSince(userId, since) {
      const total = rows
        .filter((r) => r.userId === userId && r.at >= since)
        .reduce((sum, r) => sum + r.costUsdMicros, 0);
      return Promise.resolve(total);
    },
  };
}
