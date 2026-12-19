/**
 * system_checks (T-602 design section 4): global, worker-written health facts. The voice flag is
 * off unless the AI opt-out check and the audio sweep are both recent and ok.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface SystemCheck {
  readonly ok: boolean;
  readonly checkedAt: Date;
  readonly detailCode: string | null;
}

export async function recordSystemCheck(
  tx: Tx,
  name: string,
  ok: boolean,
  detailCode: string | null = null,
): Promise<void> {
  await tx.execute(sql`
    INSERT INTO system_checks (name, ok, checked_at, detail_code)
    VALUES (${name}, ${ok}, now(), ${detailCode})
    ON CONFLICT (name) DO UPDATE
      SET ok = EXCLUDED.ok, checked_at = EXCLUDED.checked_at, detail_code = EXCLUDED.detail_code`);
}

export async function readSystemCheck(tx: Tx, name: string): Promise<SystemCheck | null> {
  const res = await tx.execute<{ ok: boolean; checked_at: Date; detail_code: string | null }>(
    sql`SELECT ok, checked_at, detail_code FROM system_checks WHERE name = ${name}`,
  );
  const row = res.rows[0];
  return row
    ? { ok: row.ok, checkedAt: new Date(row.checked_at), detailCode: row.detail_code }
    : null;
}
