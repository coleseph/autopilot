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

/** How long a preparation waits for the workflow that resumes a paused application. */
const RESUME_WAIT_MS = 5 * 60_000;

/**
 * Queues one new answer preparation after the person said what a question asks. Called after the
 * application was settled, so the state read here is the one the resolve left:
 *
 * - still paused with other items open (`waiting`): nothing yet; the resolve that resumes the
 *   application finds this confirmation (`owed`) and queues the preparation then;
 * - in review: queued now;
 * - a workflow is about to resume the application (`resuming`): queued for a little later. A
 *   preparation that finds the application in no state to prepare changes nothing;
 * - back to `drafted`: the state machine queued the preparation itself (T-956 part 4).
 */
export async function prepareAfterMapping(
  tx: Tx,
  item: { readonly id: string; readonly userId: string; readonly applicationId: string },
  trace: TraceOrigin,
  settled: { readonly confirmedNow: boolean; readonly outcome: string },
): Promise<boolean> {
  if (!settled.confirmedNow && !(await mappingOwed(tx, item))) return false;
  const res = await tx.execute<{ state: string }>(
    sql`SELECT state FROM applications WHERE id = ${item.applicationId}`,
  );
  const ready = (PREPARE_STATES as readonly string[]).includes(res.rows[0]?.state ?? '');
  if (!ready && settled.outcome !== 'resuming') return false;
  return enqueueOutbox(tx, {
    userId: item.userId,
    topic: 'workflow.prepare_answers',
    payload: { applicationId: item.applicationId, userId: item.userId },
    trace,
    idempotencyKey: `prepare:${item.applicationId}:mapping:${item.id}`,
    ...(ready ? {} : { availableAt: new Date(Date.now() + RESUME_WAIT_MS) }),
  });
}

/** A mapping the person confirmed since the application was paused, not yet prepared. */
async function mappingOwed(
  tx: Tx,
  item: { readonly id: string; readonly applicationId: string },
): Promise<boolean> {
  const res = await tx.execute(sql`
    SELECT 1 FROM needs_you_items n
     WHERE n.application_id = ${item.applicationId} AND n.id <> ${item.id}
       AND n.kind = 'field' AND n.resolution_kind = 'done'
       AND n.resolved_at >= (SELECT max(e.created_at) FROM application_events e
                              WHERE e.application_id = ${item.applicationId}
                                AND e.to_state = 'needs_you')
     LIMIT 1`);
  return res.rows.length > 0;
}
