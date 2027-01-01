/**
 * The browser's side of an attempt (T-957, docs/design/T-957.md sections 3 and 6): which
 * application waits for it, what happens to an attempt it lost, and how a send that was not
 * confirmed ends. Everything runs under the person's own scope.
 */
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { TransitionReason } from '@autopilot/contracts';
import { InvalidTransitionError } from '@autopilot/core';
import { applyTransition } from './applications.js';
import {
  closeAttempt,
  recordRunnerTrace,
  type AttemptIdentity,
  type AttemptState,
  type ParsedAttemptToken,
  type RunnerOutcome,
} from './auto-attempts.js';
import { raiseApplicationNeedsYou } from './needs-you.js';
import { autoAttempts } from './schema/applying.js';
import { flagPilotAttempt, SEND_ATS } from './send-routes.js';
import type { Tx } from './tx.js';

/** A browser that loses an application this often before a click hands it to the person. */
export const EXTENSION_TRIES = 3;
const BEFORE_CLICK: readonly AttemptState[] = ['issued', 'bundle_served', 'permit_issued'];

/**
 * Ends this person's attempts that no browser will finish: those past their 15 minutes, and those
 * of the calling browser, which asks for work only when it holds none. Never one past its click: the
 * rows are locked, so an attempt that a redemption is moving right now is read again after it and left
 * alone.
 */
export async function endLostAttempts(tx: Tx, userId: string, pairingId: string): Promise<void> {
  const rows = await tx
    .select({ id: autoAttempts.id })
    .from(autoAttempts)
    .where(
      and(
        eq(autoAttempts.userId, userId),
        eq(autoAttempts.channel, 'extension'),
        inArray(autoAttempts.state, [...BEFORE_CLICK]),
        or(eq(autoAttempts.pairingId, pairingId), sql`${autoAttempts.expiresAt} <= now()`),
      ),
    )
    .orderBy(autoAttempts.id)
    .for('update');
  for (const row of rows) await closeAttempt(tx, row.id, { outcome: 'lost' });
}

export interface WaitingApplication {
  readonly applicationId: string;
  /** Attempts a browser lost on it before the click. */
  readonly lost: number;
}

/** The oldest applications that may go out now and that no attempt holds. */
export async function listWaitingForBrowser(
  tx: Tx,
  userId: string,
  limit: number,
): Promise<WaitingApplication[]> {
  const ats = sql.join(
    SEND_ATS.map((a) => sql`${a}`),
    sql`, `,
  );
  const res = await tx.execute<{ id: string; lost: number }>(sql`
    SELECT a.id,
           (SELECT count(*)::int FROM auto_attempts t
             WHERE t.application_id = a.id AND t.channel = 'extension' AND t.state = 'expired') AS lost
      FROM applications a
     WHERE a.user_id = ${userId} AND a.state = 'auto_ready' AND a.lane = 'auto'
       AND a.ats IN (${ats})
       AND coalesce(a.send_after <= now(), true)
       AND NOT EXISTS (SELECT 1 FROM auto_attempts t
                        WHERE t.application_id = a.id
                          AND t.state IN ('issued', 'bundle_served', 'permit_issued', 'submit_intent'))
     ORDER BY a.created_at, a.id
     LIMIT ${limit}`);
  return res.rows.map((r) => ({ applicationId: r.id, lost: r.lost }));
}

/**
 * The calling browser's open attempt, whatever its step and age, under a row lock: `clicked` once
 * the server said go. Null when it is over or belongs to someone else.
 */
export async function heldAttempt(
  tx: Tx,
  token: ParsedAttemptToken & { readonly pairingId: string },
): Promise<(AttemptIdentity & { readonly clicked: boolean }) | null> {
  const [row] = await tx
    .select({
      attemptId: autoAttempts.id,
      userId: autoAttempts.userId,
      applicationId: autoAttempts.applicationId,
      targetHost: autoAttempts.targetHost,
      state: autoAttempts.state,
    })
    .from(autoAttempts)
    .where(
      and(
        eq(autoAttempts.id, token.attemptId),
        eq(autoAttempts.userId, token.userId),
        eq(autoAttempts.tokenHash, token.hash),
        eq(autoAttempts.pairingId, token.pairingId),
        inArray(autoAttempts.state, [...BEFORE_CLICK, 'submit_intent']),
      ),
    )
    .for('update');
  if (row === undefined) return null;
  const { state, ...attempt } = row;
  return { ...attempt, clicked: state === 'submit_intent' };
}

/** How a browser send ended when the hiring system did not confirm it (design D6). */
export type UnconfirmedOutcome = 'challenge' | 'not_clicked' | 'site_rejected' | 'unclear';

const ENDS: Readonly<
  Record<
    UnconfirmedOutcome,
    {
      readonly trace: RunnerOutcome;
      readonly reason: TransitionReason;
      /** The code the person's list turns into one sentence (packages/app-client needs-you). */
      readonly item: string;
      /** The pilot's own count starts again (T-959 AC 2). */
      readonly flag: boolean;
    }
  >
> = {
  challenge: {
    trace: 'challenge',
    reason: 'submit_interrupted',
    item: 'submit_interrupted',
    flag: false,
  },
  not_clicked: { trace: 'aborted', reason: 'ats_error', item: 'send_not_clicked', flag: false },
  site_rejected: { trace: 'failed', reason: 'ats_error', item: 'send_rejected', flag: true },
  unclear: { trace: 'unknown', reason: 'outcome_unknown', item: 'outcome_unknown', flag: true },
};

/**
 * A send past its go-ahead that was not confirmed goes to the person with one sentence, and is
 * never tried again: `submit_interrupted` leaves the Auto lane for good. The attempt is already
 * settled. A no-op on the application when something else moved it meanwhile.
 */
export async function finishUnconfirmedSend(
  tx: Tx,
  send: {
    readonly userId: string;
    readonly applicationId: string;
    readonly attemptId: string;
    readonly outcome: UnconfirmedOutcome;
    readonly startedAt: Date;
    readonly trace: Parameters<typeof applyTransition>[1]['trace'];
  },
): Promise<void> {
  const end = ENDS[send.outcome];
  await recordRunnerTrace(tx, {
    userId: send.userId,
    applicationId: send.applicationId,
    outcome: end.trace,
    challengeDetected: send.outcome === 'challenge',
    startedAt: send.startedAt,
    runtime: 'extension',
  });
  if (end.flag) await flagPilotAttempt(tx, send.attemptId, 'unclear', send.trace.traceId);
  try {
    await applyTransition(tx, {
      applicationId: send.applicationId,
      event: 'submit_interrupted',
      actor: 'worker:extension_send',
      reason: end.reason,
      trace: send.trace,
    });
  } catch (err) {
    if (err instanceof InvalidTransitionError) return;
    throw err;
  }
  await raiseApplicationNeedsYou(tx, {
    userId: send.userId,
    applicationId: send.applicationId,
    reason: end.item,
    workflowId: null,
  });
}
