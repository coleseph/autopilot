/**
 * T-956 part 6: applications left in `drafted` with nothing running (a workflow run that ended in
 * an error, or a dead `workflow.prepare_answers` row). The listing crosses users through one
 * definer function that returns two ids (migration `t956_drafted_recovery`); everything else here runs under the
 * application's own user.
 *
 * The recovery never moves an application. It queues `workflow.prepare_answers`, whose workflow
 * prepares and places a drafted application and writes nothing in any other state. The row's key
 * is the event that last put the application into `drafted` plus the try number, so two runs give
 * one row and an application that comes back to `drafted` later starts at one again. The tries
 * are counted from those rows; delivered outbox rows are kept for 7 days (the retention purge,
 * migration 0011) and dead rows for good, far longer than the two hours three tries take.
 */
import { sql } from 'drizzle-orm';
import type { TraceOrigin } from '@autopilot/contracts';
import { enqueueOutbox } from './outbox.js';
import type { Tx } from './tx.js';

/** Tries before the person is told: two ordinary runs, then one that goes straight to review. */
const DRAFTED_RECOVERY_TRIES = 3;
/** An application counts as stuck this long after its last change (or its deferred day). */
export const DRAFTED_STUCK_MINUTES = 30;

interface StuckDrafted {
  readonly userId: string;
  readonly applicationId: string;
}

/** System scope `drafted_recovery`. Oldest first; the function clamps both arguments. */
export async function listStuckDrafted(
  tx: Tx,
  req: { readonly ageMinutes: number; readonly limit: number },
): Promise<StuckDrafted[]> {
  const res = await tx.execute<{ user_id: string; application_id: string }>(
    sql`SELECT user_id, application_id FROM app_stuck_drafted_applications(${Math.trunc(req.ageMinutes)}, ${Math.trunc(req.limit)})`,
  );
  return res.rows.map((r) => ({ userId: r.user_id, applicationId: r.application_id }));
}

type DraftedRecoveryStep =
  /** A preparation was queued; the third goes to review without preparing (`unprepared`). */
  | { readonly kind: 'queued'; readonly attempt: number; readonly unprepared: boolean }
  /** Every try was used and the application is still drafted: the caller tells the person. */
  | { readonly kind: 'exhausted' }
  /** The last try is younger than the gap: its run may still be going. */
  | { readonly kind: 'recent' }
  /** No longer drafted (or gone): nothing to do. */
  | { readonly kind: 'moved' };

/**
 * One stuck application, under its own user's scope, with the application row locked: queues the
 * next try or says that the tries are used up. Writes one outbox row at most and nothing else, so
 * the application's `updated_at` does not move.
 */
export async function queueDraftedRecovery(
  tx: Tx,
  req: {
    readonly userId: string;
    readonly applicationId: string;
    readonly gapMinutes: number;
    readonly trace: TraceOrigin;
  },
): Promise<DraftedRecoveryStep> {
  const head = await tx.execute<{ event_id: string | null }>(sql`
    SELECT (SELECT e.id FROM application_events e
             WHERE e.application_id = a.id AND e.to_state = 'drafted'
             ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS event_id
      FROM applications a
     WHERE a.id = ${req.applicationId} AND a.user_id = ${req.userId} AND a.state = 'drafted'
       FOR UPDATE OF a`);
  const eventId = head.rows[0]?.event_id ?? null;
  if (eventId === null) return { kind: 'moved' };
  const prefix = `${eventId}:recover:`;
  const tried = await tx.execute<{ n: number; recent: boolean }>(sql`
    SELECT count(*)::int AS n,
           coalesce(max(o.created_at) > now() - make_interval(mins => ${Math.trunc(req.gapMinutes)}), false) AS recent
      FROM outbox o
     WHERE o.user_id = ${req.userId} AND o.topic = 'workflow.prepare_answers'
       AND starts_with(o.idempotency_key, ${prefix})`);
  const n = tried.rows[0]?.n ?? 0;
  if (tried.rows[0]?.recent === true) return { kind: 'recent' };
  if (n >= DRAFTED_RECOVERY_TRIES) return { kind: 'exhausted' };
  const attempt = n + 1;
  const unprepared = attempt === DRAFTED_RECOVERY_TRIES;
  await enqueueOutbox(tx, {
    userId: req.userId,
    topic: 'workflow.prepare_answers',
    payload: {
      applicationId: req.applicationId,
      userId: req.userId,
      ...(unprepared ? { mode: 'unprepared' as const } : {}),
    },
    trace: req.trace,
    idempotencyKey: `${prefix}${String(attempt)}`,
  });
  return { kind: 'queued', attempt, unprepared };
}
