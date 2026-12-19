/**
 * Repository for the llm_calls ledger (T-106). Kept in packages/db so callers never build
 * queries against the table themselves; both functions run inside a transaction the caller
 * opened with withUserTx or withSystemTx, so RLS applies.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { llmCalls } from './schema/index.js';
import type { Tx } from './tx.js';

export type LlmCallInsert = typeof llmCalls.$inferInsert;

export async function insertLlmCall(tx: Tx, row: LlmCallInsert): Promise<void> {
  await tx.insert(llmCalls).values(row);
}

/** Sum of cost_usd_micros for the user's ledger rows created at or after `since`. */
export async function sumLlmCostSince(tx: Tx, userId: string, since: Date): Promise<number> {
  const rows = await tx
    .select({ total: sql<string>`coalesce(sum(${llmCalls.costUsdMicros}), 0)` })
    .from(llmCalls)
    .where(and(eq(llmCalls.userId, userId), gte(llmCalls.createdAt, since)));
  return Number(rows[0]?.total ?? 0);
}
