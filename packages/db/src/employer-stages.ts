/**
 * Hiring stages between the two sides (T-969 part 3d, docs/design/T-969.md section 6 and condition 3).
 *
 * `employerSetStage` runs on the employer's side: the database function checks the organisation, the
 * person's role and that the copy is still shared, and queues one message for the candidate's side.
 * `applyEmployerStage` runs on the candidate's side, as that user: it finds the application in the
 * user's own receipts and asks `transition()`. A stage the application cannot take from where it is
 * changes nothing, is audited once, and is never tried again.
 */
import type { EmployerStage, TraceOrigin } from '@autopilot/contracts';
import {
  EMPLOYER_STAGE_ACTOR,
  EMPLOYER_STAGE_EVENTS,
  InvalidTransitionError,
} from '@autopilot/core';
import { and, desc, eq, sql } from 'drizzle-orm';
import { applyTransition } from './applications.js';
import { employerRows } from './employer-jobs.js';
import { applicationEvents } from './schema/applying.js';
import { auditEvents } from './schema/platform.js';
import { applicationReceipts } from './schema/shared-applications.js';
import type { Tx } from './tx.js';

export type SetStageResult = 'changed' | 'unchanged' | 'too_many_changes' | 'not_found';

/** `not_found` covers unknown, withdrawn, another organisation's, and an unverified organisation. */
export async function employerSetStage(
  tx: Tx,
  s: { readonly copyId: string; readonly stage: EmployerStage; readonly traceId: string },
): Promise<SetStageResult> {
  const [row] = await employerRows<{ result: SetStageResult }>(
    tx,
    sql`SELECT employer_set_stage(${s.copyId}::uuid, ${s.stage}, ${s.traceId}) AS result`,
  );
  if (row === undefined) throw new Error('employer_set_stage gave no answer');
  return row.result;
}

export type StageOutcome = 'moved' | 'ignored' | 'repeated' | 'gone';

/** True when this very event was already applied: a message is delivered at least once. */
async function alreadyApplied(tx: Tx, applicationId: string, stage: EmployerStage) {
  const [last] = await tx
    .select({ event: applicationEvents.event, actor: applicationEvents.actor })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  return last?.actor === EMPLOYER_STAGE_ACTOR && last.event === EMPLOYER_STAGE_EVENTS[stage];
}

/** Runs in the candidate's own transaction (row-level security limits it to that user). */
export async function applyEmployerStage(
  tx: Tx,
  s: {
    readonly userId: string;
    readonly copyId: string;
    readonly stage: EmployerStage;
    readonly trace: TraceOrigin;
  },
): Promise<StageOutcome> {
  const [receipt] = await tx
    .select({ applicationId: applicationReceipts.applicationId })
    .from(applicationReceipts)
    .where(and(eq(applicationReceipts.copyId, s.copyId), eq(applicationReceipts.userId, s.userId)));
  // The application was deleted since, and its receipt with it.
  if (receipt === undefined) return 'gone';
  const { applicationId } = receipt;
  let outcome: StageOutcome = 'moved';
  try {
    // A savepoint, so a refused move leaves room for the audit row.
    await tx.transaction((sp) =>
      applyTransition(sp, {
        applicationId,
        event: EMPLOYER_STAGE_EVENTS[s.stage],
        actor: EMPLOYER_STAGE_ACTOR,
        trace: s.trace,
      }),
    );
  } catch (err) {
    if (!(err instanceof InvalidTransitionError)) throw err;
    if (await alreadyApplied(tx, applicationId, s.stage)) return 'repeated';
    outcome = 'ignored';
  }
  await tx.insert(auditEvents).values({
    userId: s.userId,
    actor: 'system:employer_stage',
    action: outcome === 'moved' ? 'application.employer_stage' : 'employer_stage.ignored',
    targetType: 'application',
    targetId: applicationId,
    reason: 'policy',
    traceId: s.trace.traceId,
  });
  return outcome;
}
