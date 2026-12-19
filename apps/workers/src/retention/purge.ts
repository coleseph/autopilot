/**
 * Retention purge job (T-210, docs/design/T-210.md section 4). Each scheduled rule in the register
 * becomes a batched DELETE under the `retention_purge` system scope. The scope's policies show
 * only rows that are already due, so a bug here cannot delete a live row. One `data.delete` audit
 * row per table per run records the count. The database clock decides what is due.
 */
import { PURGE_SKIPPED, RETENTION_RULES, purgeSpecs, purgeStatement } from '@autopilot/core';
import type { DataAccess } from '@autopilot/db';
import { currentTraceId, writeAudit } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';

export const PURGE_BATCH_SIZE = 5000;
/** Stops one run from monopolising a worker; the next run continues. */
export const MAX_BATCHES_PER_TABLE = 200;

export interface TablePurgeResult {
  table: string;
  deleted: number;
  /** True when the batch cap stopped the table before it ran dry. */
  more: boolean;
}

export interface PurgeSummary {
  purged: TablePurgeResult[];
  skipped: Array<{ table: string; reason: string }>;
}

export async function runRetentionPurge(
  data: DataAccess,
  options: { batchSize?: number; maxBatches?: number } = {},
): Promise<PurgeSummary> {
  const batchSize = options.batchSize ?? PURGE_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? MAX_BATCHES_PER_TABLE;
  const traceId = currentTraceId() ?? randomUUID();
  const request = { scope: 'retention_purge' as const, traceId };
  const purged: TablePurgeResult[] = [];

  for (const spec of purgeSpecs(RETENTION_RULES)) {
    const statement = purgeStatement(spec).replace('$1', String(Math.trunc(batchSize)));
    let deleted = 0;
    let more = false;
    for (let batch = 0; ; batch += 1) {
      if (batch >= maxBatches) {
        more = true;
        break;
      }
      const count = await data.withSystemTx(
        { ...request, reason: `retention purge ${spec.table}` },
        async (tx) => {
          const res = await tx.execute(sql.raw(statement));
          return res.rowCount ?? 0;
        },
      );
      deleted += count;
      if (count < batchSize) break;
    }
    if (deleted > 0) {
      await data.withSystemTx(
        { ...request, reason: `retention audit ${spec.table}` },
        (tx) =>
          writeAudit(tx, {
            userId: null,
            actor: 'system:retention_purge',
            action: 'data.delete',
            target: { type: 'system_scope', id: `${spec.table}:${deleted}` },
            reason: 'retention',
          }),
      );
    }
    purged.push({ table: spec.table, deleted, more });
  }

  const skipped = Object.entries(PURGE_SKIPPED).map(([table, reason]) => ({ table, reason }));
  return { purged, skipped };
}
