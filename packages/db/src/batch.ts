/**
 * T-714 §5: batched writes. Multi-row statements take at most WRITE_CHUNK rows (one JSON parameter
 * through jsonb_to_recordset). Every chunk is an idempotent upsert or update inside the caller's
 * transaction, so atomicity is unchanged and a retried chunk writes the same rows.
 */
export const WRITE_CHUNK = 500;

export function chunks<T>(rows: readonly T[], size = WRITE_CHUNK): T[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('chunk size must be a positive integer');
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}
