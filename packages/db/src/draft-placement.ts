/**
 * The database half of placing a drafted application (T-956 part 4, design section 6, "Draft
 * stage"). The caller holds the application row lock in a user-scoped transaction.
 */
import type { Lane, TraceOrigin } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** Questions only the person can answer that are still open for this application. */
export async function countOpenQuestions(tx: Tx, applicationId: string): Promise<number> {
  const res = await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM needs_you_items
     WHERE application_id = ${applicationId} AND kind = 'field' AND resolved_at IS NULL`);
  return res.rows[0]?.n ?? 0;
}

/**
 * Writes the lane the rules gave a drafted application, before `route_to_lane` reads it. Lane only,
 * never state, and only while the application is `drafted` (the T-704 cover gate works the same
 * way). A change is audited as `application.lane_placed` with the two lanes and no text. Returns
 * false when the application is not drafted any more.
 */
export async function placeDraftedLane(
  tx: Tx,
  input: {
    readonly userId: string;
    readonly applicationId: string;
    readonly lane: Lane;
    readonly trace: TraceOrigin;
  },
): Promise<boolean> {
  const res = await tx.execute<{ lane: string | null }>(sql`
    SELECT lane FROM applications
     WHERE id = ${input.applicationId} AND user_id = ${input.userId} AND state = 'drafted'
       FOR UPDATE`);
  const row = res.rows[0];
  if (row === undefined) return false;
  if (row.lane === input.lane) return true;
  // The row is locked above and was read as drafted there, so the id is enough here.
  await tx.execute(sql`
    UPDATE applications SET lane = ${input.lane}
     WHERE id = ${input.applicationId} AND user_id = ${input.userId}`);
  await tx.execute(sql`
    INSERT INTO audit_events (user_id, actor, action, target_type, target_id, reason, trace_id)
    VALUES (${input.userId}, 'system:draft', 'application.lane_placed', 'application',
            ${input.applicationId}, ${`${row.lane ?? 'none'}_to_${input.lane}`}, ${input.trace.traceId})`);
  return true;
}

/**
 * Stores why the lane policy placed an application where it is (T-956 D1): the policy's reason
 * codes, written in the transaction of the move they caused. The review screen says them in plain
 * words. An empty list clears what an earlier placement left.
 */
export async function storePlacementReasons(
  tx: Tx,
  applicationId: string,
  codes: readonly string[],
): Promise<void> {
  await tx.execute(sql`
    UPDATE applications SET placement_reasons = ${`{${[...new Set(codes)].join(',')}}`}::text[]
     WHERE id = ${applicationId}`);
}
