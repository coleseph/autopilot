/**
 * Break-glass review writes (T-512 part 2c-2c). Caller holds the `breakglass_review` scope; the only
 * write is app_breakglass_record_use(), which adds `breakglass.use` to one user's audit log.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export interface BreakglassUse {
  readonly userId: string;
  readonly requesterId: string;
  readonly requestId: string;
  readonly incidentId: string;
}

/** True when a row was added; false when the user already has one for this request or is unknown. */
export async function recordBreakglassUse(tx: Tx, use: BreakglassUse): Promise<boolean> {
  const res = await tx.execute<{ ok: boolean }>(sql`
    SELECT app_breakglass_record_use(
      ${use.userId}::uuid, ${use.requesterId}::uuid, ${use.requestId}::uuid, ${use.incidentId}) AS ok`);
  return res.rows[0]?.ok === true;
}
