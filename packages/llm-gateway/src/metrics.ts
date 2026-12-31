/**
 * Gateway call metrics (T-718 section 3.3). Recorded where every call ends (the ledger write), so
 * cache hits, refusals, budget refusals and transport failures are all counted. Spend stays on
 * the `llm.call` log line and its metric filter (D4).
 */
import { DURATION_BUCKETS_MS, defineCounter, defineHistogram } from '@autopilot/observability';
import type { LedgerOutcome } from './ledger.js';

const OUTCOMES = ['ok', 'refused', 'error', 'budget_refused'] as const;
type CallOutcome = (typeof OUTCOMES)[number];

export const llmCalls = defineCounter({
  name: 'llm.calls',
  description: 'Model calls by model family and outcome',
  unit: '1',
  attributes: ['model', 'outcome'],
  outcomes: OUTCOMES,
  // The llm-refusals-high alarm sums budget refusals over both model families.
  rollups: [['outcome']],
});

export const llmCallDuration = defineHistogram({
  name: 'llm.call.duration',
  description: 'Model call time, gateway entry to ledger write, by model family',
  unit: 'ms',
  attributes: ['model'],
  boundaries: DURATION_BUCKETS_MS,
});

/**
 * T-863 D7: model calls that a visitor without an account did not get, by the limit that said no.
 * `pot` means every visitor gets rules only until midnight UTC (alarmed). These refusals write no
 * ledger row, so a crowd cannot fill the table.
 */
export const startModelRefused = defineCounter({
  name: 'start.model_refused',
  description: 'Model calls refused for visitors without an account, by reason',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['guest', 'address', 'pot', 'notice', 'unavailable'],
});

const BY_LEDGER: Readonly<Record<LedgerOutcome, CallOutcome>> = {
  ok: 'ok',
  cache_hit: 'ok',
  over_budget: 'budget_refused',
  budget_unavailable: 'budget_refused',
  refused: 'refused',
  truncated: 'error',
  schema_invalid: 'error',
  replay_miss: 'error',
  transport_failed: 'error',
  rate_limited: 'error',
  overloaded: 'error',
  transient: 'error',
  permanent: 'error',
  circuit_open: 'error',
};

/** The ADR-0008 family of a model id: the attribute never carries the full id. */
export function modelFamily(model: string): 'sonnet' | 'opus' {
  return model.includes('opus') ? 'opus' : 'sonnet';
}

export function recordCall(model: string, outcome: LedgerOutcome, durationMs: number): void {
  const family = modelFamily(model);
  llmCalls.add(1, { model: family, outcome: BY_LEDGER[outcome] });
  llmCallDuration.record(durationMs, { model: family });
}
