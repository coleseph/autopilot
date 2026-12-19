/**
 * The llm_calls ledger (doc 04 section 8). One row per gateway call, including calls that were
 * refused before reaching the model (over budget, guard hits) so spend and abuse are visible.
 * Rows carry no prompt or completion text.
 */
import type { Effort, ModelId } from './models.js';

export type LedgerOutcome =
  | 'ok'
  | 'cache_hit'
  | 'over_budget'
  | 'budget_unavailable'
  | 'refused'
  | 'truncated'
  | 'schema_invalid'
  | 'replay_miss'
  | 'transport_failed';

export interface LedgerRow {
  readonly userId: string | null;
  readonly route: string;
  readonly model: ModelId;
  readonly effort: Effort;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsdMicros: number;
  readonly promptVersion: string;
  readonly cacheHit: boolean;
  readonly outcome: LedgerOutcome;
  readonly traceId: string | null;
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
