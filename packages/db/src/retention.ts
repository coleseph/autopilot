/**
 * Executes one retention purge statement (T-210). Raw SQL stays inside packages/db (TM-DB-05);
 * the statement comes from the static register rules via @autopilot/core's purgeStatement and
 * only runs under system scope `retention_purge`, whose policies expose due rows alone.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export async function runPurgeStatement(tx: Tx, statement: string): Promise<number> {
  const res = await tx.execute(sql.raw(statement));
  return res.rowCount ?? 0;
}
