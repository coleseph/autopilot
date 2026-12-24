/**
 * T-810 journey 6 (b): a `workflow.draft` row that goes dead means the draft never started, so the
 * application would sit in `queued` (or `drafting`) forever with nothing on the user's list. This
 * dead hook moves it to needs_you (`draft_failed`) through core/state-machine.transition and
 * raises one application item, `delivery_failed`, with no workflow waiting: the user's "done"
 * resumes the application, which writes a fresh `workflow.draft`.
 *
 * It acts only when the dead row is still the application's current draft attempt and the
 * application is still waiting on it (`queued`, or `drafting` from a resolve that never started a
 * run). A row requeued by an admin that dies again, or an old row behind a newer attempt, finds the
 * application already moved and writes nothing. The item upserts on the application, so a second
 * death never stacks a second item.
 */
import { AppError, type ApplicationState, type DraftItemReason } from '@autopilot/contracts';
import { InvalidTransitionError } from '@autopilot/core';
import {
  applyTransition,
  auditEvents,
  latestDraftStartEventId,
  raiseApplicationNeedsYou,
  readApplicationHead,
  type DataAccess,
  type OutboxMessage,
} from '@autopilot/db';
import { currentTraceId, injectCarrier } from '@autopilot/observability';
import type { OutboxDeadHook } from '../workflows/dispatcher.js';
import { draftStartEventId } from './workflow.js';

export const DELIVERY_FAILED: DraftItemReason = 'delivery_failed';
const ACTOR = 'worker:outbox' as const;
const AUDIT_ACTOR = 'system:outbox';
const WAITING: ReadonlySet<ApplicationState> = new Set(['queued', 'drafting']);

export type DraftDeadOutcome = 'raised' | 'superseded' | 'moved';

/** Tell the user about one dead `workflow.draft` row. Exported for tests; see `draftDeadHook`. */
export async function raiseDeadDraft(
  data: DataAccess,
  message: OutboxMessage<'workflow.draft'>,
): Promise<DraftDeadOutcome> {
  const { applicationId, userId } = message.payload;
  const eventId = draftStartEventId(message.idempotencyKey);
  if (eventId === null) throw new AppError('internal', 'workflow.draft row has no start event');
  const traceId = currentTraceId();
  return data.withUserTx(userId, async (tx): Promise<DraftDeadOutcome> => {
    if ((await latestDraftStartEventId(tx, applicationId)) !== eventId) return 'superseded';
    const head = await readApplicationHead(tx, applicationId);
    if (head === null || !WAITING.has(head.state)) return 'moved';
    try {
      await applyTransition(tx, {
        applicationId,
        event: 'raise_needs_you',
        actor: ACTOR,
        reason: 'draft_failed',
        trace: { traceId, carrier: injectCarrier() },
      });
    } catch (err) {
      if (err instanceof InvalidTransitionError) return 'moved';
      throw err;
    }
    await raiseApplicationNeedsYou(tx, {
      userId,
      applicationId,
      reason: DELIVERY_FAILED,
      workflowId: null,
    });
    await tx.insert(auditEvents).values({
      userId,
      actor: AUDIT_ACTOR,
      action: 'outbox.dead.raised',
      targetType: 'application',
      targetId: applicationId,
      reason: 'policy',
      traceId,
    });
    return 'raised';
  });
}

/** The `workflow.draft` dead hook for the dispatcher. */
export const draftDeadHook =
  (data: DataAccess): OutboxDeadHook<'workflow.draft'> =>
  async (message) => {
    await raiseDeadDraft(data, message);
  };
