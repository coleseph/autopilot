/**
 * "That was wrong" on a sorted reply (T-1015 AC 5, docs/design/T-1013.md 3.5). The person picks the right
 * category. The earlier move of their application is undone by the same undo as any email move; the
 * new category then moves the application by the same rules as the sorter did, and leaves an undo row.
 * If the application has moved since, it is kept as it is and only the label changes. Never a model call.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import {
  findMailToCorrect,
  recordEmailOutcome,
  setEmailCategory,
  undoEmailOutcome,
  type Tx,
} from '@autopilot/db';
import { OUTCOME_EVENTS } from '../outcomes/match.js';

/** What the person may choose. A sign-in code is never chosen to or from: rules alone own it. */
export const CORRECTABLE_CATEGORIES = [
  'interview_scheduling',
  'assessment_action',
  'rejection',
  'auto_ack',
  'recruiter_outreach',
  'other',
] as const;
export type CorrectableCategory = (typeof CORRECTABLE_CATEGORIES)[number];

export type CorrectResult =
  | { readonly kind: 'not_found' }
  | { readonly kind: 'unchanged' }
  | {
      readonly kind: 'changed';
      readonly eventId: string;
      /** `kept`: the application moved since, so it was left alone. */
      readonly application: 'reverted' | 'moved' | 'kept' | 'none';
    };

export async function correctJobMail(
  tx: Tx,
  o: {
    readonly userId: string;
    readonly messageId: string;
    readonly category: CorrectableCategory;
    readonly trace: TraceOrigin;
  },
): Promise<CorrectResult> {
  const row = await findMailToCorrect(tx, o.userId, o.messageId);
  if (row === null || row.category === 'verification_code') return { kind: 'not_found' };
  if (row.category === o.category) return { kind: 'unchanged' };
  const undone = await undoEmailOutcome(tx, {
    userId: o.userId,
    emailEventId: row.eventId,
    trace: o.trace,
  });
  await setEmailCategory(tx, o.userId, row.eventId, o.category);
  if (undone === 'refused') return { kind: 'changed', eventId: row.eventId, application: 'kept' };
  const event = OUTCOME_EVENTS[o.category as keyof typeof OUTCOME_EVENTS] as
    (typeof OUTCOME_EVENTS)[keyof typeof OUTCOME_EVENTS] | undefined;
  if (event !== undefined && row.applicationId !== null) {
    const moved = await recordEmailOutcome(tx, {
      userId: o.userId,
      emailEventId: row.eventId,
      applicationId: row.applicationId,
      event,
      live: true,
      trace: o.trace,
    });
    if (moved === 'moved') return { kind: 'changed', eventId: row.eventId, application: 'moved' };
  }
  return {
    kind: 'changed',
    eventId: row.eventId,
    application: undone === 'undone' ? 'reverted' : 'none',
  };
}
