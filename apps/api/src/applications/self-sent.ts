/**
 * T-1021: "I sent it myself", the API half. The snapshot of what was sent is written first, with the
 * person's key, in the same transaction as the mark (the state machine refuses `submitted` without
 * one). The record says `user_reported`: never confirmed by the site (docs/plan/08, T-1021).
 */
import { AppError } from '@autopilot/contracts';
import type { UserKey } from '@autopilot/crypto';
import {
  ApplicationNotFoundError,
  endOpenStepFillSession,
  markSentByPerson,
  SelfSentRefusedError,
  usableFormSchemaId,
  type Tx,
} from '@autopilot/db';
import { InvalidTransitionError } from '@autopilot/core';
import { applicationEvents, applications } from '@autopilot/db';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { and, desc, eq } from 'drizzle-orm';
import type { UserTx } from '../deps';
import { outsideOnly } from './in-app';
import { snapshotSubmittedApplication } from '@autopilot/sending';

export interface SelfSentDeps {
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
  readonly keys: { get(userId: string): Promise<UserKey> };
}

export async function markSent(
  deps: SelfSentDeps,
  userId: string,
  applicationId: string,
): Promise<{ state: 'submitted' }> {
  const key = await deps.keys.get(userId);
  return deps.db.withUserTx(userId, async (t) => {
    const tx = t as Tx;
    const [row] = await tx
      .select({ jobId: applications.jobId, state: applications.state })
      .from(applications)
      .where(and(eq(applications.id, applicationId), eq(applications.userId, userId)));
    if (row === undefined) throw new AppError('not_found', 'Not found');
    await outsideOnly(tx, applicationId);
    // A second press, from another screen: the answer stands and nothing is written or counted twice.
    if (row.state === 'submitted' && (await lastMarkWasReport(tx, applicationId)))
      return { state: 'submitted' as const };
    try {
      const formSchemaId = row.jobId === null ? null : await usableFormSchemaId(tx, row.jobId);
      await snapshotSubmittedApplication(tx, userId, applicationId, formSchemaId, key);
      await markSentByPerson(tx, { userId, applicationId, trace: currentOrigin() });
      // T-754: the person's open fill session for this application, if any, is over.
      await endOpenStepFillSession(tx, applicationId, 'user_reported');
      await writeAudit(tx, {
        userId,
        actor: `user:${userId}`,
        action: 'application.submit.self_reported',
        target: { type: 'application', id: applicationId },
      });
      return { state: 'submitted' as const };
    } catch (err) {
      if (err instanceof SelfSentRefusedError)
        throw new AppError('conflict', 'This application cannot be marked sent yet', [
          { path: 'state', code: err.reason },
        ]);
      if (err instanceof InvalidTransitionError)
        throw new AppError('conflict', 'This application cannot be marked sent now', [
          { path: 'state', code: err.code },
        ]);
      if (err instanceof ApplicationNotFoundError) throw new AppError('not_found', 'Not found');
      throw err;
    }
  });
}

async function lastMarkWasReport(tx: Tx, applicationId: string): Promise<boolean> {
  const [last] = await tx
    .select({ event: applicationEvents.event, reason: applicationEvents.reason })
    .from(applicationEvents)
    .where(eq(applicationEvents.applicationId, applicationId))
    .orderBy(desc(applicationEvents.createdAt), desc(applicationEvents.id))
    .limit(1);
  return last?.event === 'mark_submitted_manually' && last.reason === 'user_reported';
}
