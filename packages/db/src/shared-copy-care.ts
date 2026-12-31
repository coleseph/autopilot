/**
 * What becomes of the copies employers received (T-969 part 3c). Runs under system scope
 * `shared_copies`, only through the two SECURITY DEFINER functions of migration t969_copy_care.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** Drops the content and the key of withdrawn copies whose hold is over. Returns how many. */
export async function shredSharedCopies(tx: Tx, limit: number, traceId: string): Promise<number> {
  const res = await tx.execute<{ n: number }>(
    sql`SELECT app_shred_shared_copies(${Math.trunc(limit)}, ${traceId}) AS n`,
  );
  return res.rows[0]?.n ?? 0;
}

/** Of these object keys, the ones no copy names. A key of another shape is never among them. */
export async function unreferencedSharedFiles(
  tx: Tx,
  keys: readonly string[],
): Promise<ReadonlySet<string>> {
  if (keys.length === 0) return new Set();
  const res = await tx.execute<{ key: string }>(
    sql`SELECT k AS key FROM app_unreferenced_shared_files(ARRAY[${sql.join(
      keys.map((k) => sql`${k}`),
      sql`, `,
    )}]::text[]) k`,
  );
  return new Set(res.rows.map((r) => r.key));
}
