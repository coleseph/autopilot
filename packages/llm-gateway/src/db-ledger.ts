/**
 * Postgres ledger over @autopilot/db (T-101/T-102). User rows are written and summed inside
 * the user's RLS transaction; shared, user-less calls (public job text) use the
 * `llm_ledger_shared` system scope. Ledger writes happen after the model call returns, never
 * inside a transaction that is waiting on the network (T-102 AC 3).
 */
import { insertLlmCall, sumLlmCostSince, type DataAccess } from '@autopilot/db';
import type { LedgerRow, LedgerStore } from './ledger.js';

import { currentOrigin } from '@autopilot/observability';
function values(row: LedgerRow) {
  return {
    userId: row.userId,
    route: row.route,
    model: row.model,
    effort: row.effort,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    costUsdMicros: row.costUsdMicros,
    promptVersion: row.promptVersion,
    cacheHit: row.cacheHit,
    outcome: row.outcome,
    traceId: row.traceId,
    transport: row.transport ?? null,
  };
}

export function createDbLedger(data: DataAccess): LedgerStore {
  return {
    async record(row) {
      if (row.userId !== null) {
        await data.withUserTx(row.userId, (tx) => insertLlmCall(tx, values(row)));
        return;
      }
      await data.withSystemTx(
        {
          scope: 'llm_ledger_shared',
          reason: `ledger row for shared route ${row.route}`,
          trace: currentOrigin(),
        },
        (tx) => insertLlmCall(tx, values(row)),
      );
    },
    userSpendSince(userId, since) {
      return data.withUserTx(userId, (tx) => sumLlmCostSince(tx, userId, since));
    },
  };
}
