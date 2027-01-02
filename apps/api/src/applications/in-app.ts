/**
 * The person's side of an application to an employer in the app (T-969 part 4, docs/design/T-969.md D5
 * and section 7): their own Send, the receipt and the withdrawal.
 *
 * - Send approves and delivers in one transaction (packages/sending). The checks of the review's own
 *   approval run inside it, so a press that is refused leaves the application in review.
 * - The same press may arrive twice. The second finds the approval event under its key and the receipt,
 *   and answers what the first did.
 * - An in-app application is never left approved without being sent: `approveOutside` refuses it, so it
 *   can never appear among the applications to finish on a computer.
 * - Refusals carry a code. No answer, name or file is logged.
 */
import { AppError, type ApplicationReceiptView } from '@autopilot/contracts';
import {
  applyTransition,
  employerOpenedOn,
  eventWithClientKey,
  inAppRecipient,
  lockReviewTarget,
  readReceipt,
  type Tx,
} from '@autopilot/db';
import { InvalidTransitionError } from '@autopilot/core';
import { currentOrigin } from '@autopilot/observability';
import { sendInAppByPerson, type InAppSendDeps } from '@autopilot/sending';
import type { InAppSendRequest, InAppSendService } from './in-app-types';
import { reviewApprove } from './review-actions';

const conflict = (message: string, path: string, code: string): AppError =>
  new AppError('conflict', message, [{ path, code }]);
const stateRefusal = (state: string | null): AppError =>
  conflict('The application is not in a state that allows this', 'state', state ?? 'unknown');
const notInApp = (): AppError =>
  conflict('This application was not sent in the app', 'application', 'not_in_app');

/**
 * A job in the app has one press, Send. Approve, the stored press for the runner (T-1011) and "I sent it
 * myself" (T-1021) are for jobs on another system.
 */
export async function outsideOnly(tx: Tx, applicationId: string): Promise<void> {
  if ((await inAppRecipient(tx, applicationId)) !== null)
    throw conflict('Applications to this job are sent in the app', 'application', 'send_in_app');
}

/** The review's Approve, for a job on another system. */
export async function approveOutside(
  tx: Tx,
  userId: string,
  applicationId: string,
  input: Parameters<typeof reviewApprove>[3],
): ReturnType<typeof reviewApprove> {
  await outsideOnly(tx, applicationId);
  return reviewApprove(tx, userId, applicationId, input);
}

export async function receiptView(
  tx: Tx,
  applicationId: string,
): Promise<ApplicationReceiptView | null> {
  const r = await readReceipt(tx, applicationId);
  if (r === null) return null;
  return {
    orgName: r.orgName,
    jobTitle: r.jobTitle,
    sentAt: r.sentAt.toISOString(),
    sentBy: r.actor === 'user' ? 'you' : 'automatic',
    sharedFields: r.sharedFields,
    openedOn: await employerOpenedOn(tx, applicationId),
    withdrawnAt: r.withdrawnAt?.toISOString() ?? null,
  };
}

/** Takes the application back: the state move closes the employer's copy in this transaction. */
export async function withdrawInApp(
  tx: Tx,
  userId: string,
  applicationId: string,
): Promise<{ state: 'withdrawn'; withdrawnAt: string }> {
  const target = await lockReviewTarget(tx, applicationId);
  if (target === null) throw new AppError('not_found', 'application not found');
  if ((await readReceipt(tx, applicationId)) === null) throw notInApp();
  if (target.state !== 'withdrawn') {
    try {
      await applyTransition(tx, {
        applicationId,
        event: 'withdraw',
        actor: `user:${userId}`,
        trace: currentOrigin(),
      });
    } catch (err) {
      if (err instanceof InvalidTransitionError) throw stateRefusal(err.from);
      throw err;
    }
  }
  const at = (await readReceipt(tx, applicationId))?.withdrawnAt;
  if (at == null) throw new Error('a withdrawn application kept an open copy');
  return { state: 'withdrawn', withdrawnAt: at.toISOString() };
}

/** As in documents.ts: rendering is synchronous, so this bounds event-loop time per process. */
const MAX_IN_FLIGHT_SENDS = 2;

export function createInAppSendService(deps: InAppSendDeps): InAppSendService {
  let inFlight = 0;
  return {
    async send(userId, applicationId, input) {
      if (inFlight >= MAX_IN_FLIGHT_SENDS)
        throw new AppError('rate_limited', 'Too many applications being sent; try again shortly', [
          { path: 'application', code: 'busy' },
        ]);
      inFlight += 1;
      try {
        return await sendOnce(deps, userId, applicationId, input);
      } finally {
        inFlight -= 1;
      }
    },
  };
}

async function sendOnce(
  deps: InAppSendDeps,
  userId: string,
  applicationId: string,
  input: InAppSendRequest,
): Promise<{ state: 'submitted'; sentAt: string }> {
  const { formVersionId, ...approval } = input;
  const out = await sendInAppByPerson(deps, { userId, applicationId, formVersionId }, (tx) =>
    reviewApprove(tx, userId, applicationId, approval),
  );
  if (out.kind === 'refused') throw conflict('The application was not sent', 'send', out.code);
  const sentAt = await deps.data.withUserTx(userId, async (tx) => {
    const receipt = await readReceipt(tx, applicationId);
    if (out.kind === 'sent') return receipt?.sentAt;
    // An earlier try of this same press sent it; any other press meets an application that moved on.
    const keyed = await eventWithClientKey(tx, applicationId, input.clientKey);
    return keyed?.event === 'approve' && keyed.actor === `user:${userId}`
      ? receipt?.sentAt
      : undefined;
  });
  if (sentAt === undefined) {
    if (out.kind === 'sent') throw new Error('a sent application has no receipt');
    throw stateRefusal(out.state);
  }
  return { state: 'submitted', sentAt: sentAt.toISOString() };
}
