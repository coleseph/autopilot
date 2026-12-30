/**
 * T-956 ask once, "say what this question asks": a plain question whose wording looks like one we
 * never answer from a guess offers the intents it may be (the worker stores their keys with the
 * item). The person picks one; the API writes the confirmation through the intents store, and the
 * application's answers are prepared again so the field takes that intent's saved answer, or is
 * asked under it. Only an offered intent is accepted, so a request cannot map a question to an
 * intent the wording never pointed at.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import { sql } from 'drizzle-orm';
import { PREPARE_STATES } from './answer-prep.js';
import { mappingChoicesOf } from './needs-you-context.js';
import { NeedsYouConflictError } from './needs-you-question.js';
import { enqueueOutbox } from './outbox.js';
import type { Tx } from './tx.js';

/** What the caller hands to intents `confirmMapping`. */
export interface ChosenMapping {
  readonly askedField: unknown;
  readonly intentKey: string;
}

/** Throws unless the item is a field item that offers this intent. */
export function chosenMapping(
  item: {
    readonly kind: string;
    readonly intent_key: string | null;
    readonly context: { readonly askedField?: unknown; readonly mappingChoices?: unknown } | null;
  },
  intentKey: string,
): ChosenMapping {
  if (item.kind !== 'field' || item.intent_key !== null)
    throw new NeedsYouConflictError('wrong_kind');
  if (!mappingChoicesOf(item.context).includes(intentKey))
    throw new NeedsYouConflictError('not_offered');
  return { askedField: item.context?.askedField, intentKey };
}

/**
 * Queues one new answer preparation for an application in review. An application paused in
 * needs_you is left alone: its resume decides what runs next.
 */
export async function prepareAfterMapping(
  tx: Tx,
  item: { readonly id: string; readonly userId: string; readonly applicationId: string },
  trace: TraceOrigin,
): Promise<boolean> {
  const res = await tx.execute<{ state: string }>(
    sql`SELECT state FROM applications WHERE id = ${item.applicationId}`,
  );
  if (!(PREPARE_STATES as readonly string[]).includes(res.rows[0]?.state ?? '')) return false;
  return enqueueOutbox(tx, {
    userId: item.userId,
    topic: 'workflow.prepare_answers',
    payload: { applicationId: item.applicationId, userId: item.userId },
    trace,
    idempotencyKey: `prepare:${item.applicationId}:mapping:${item.id}`,
  });
}
