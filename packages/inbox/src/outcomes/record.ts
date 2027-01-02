/**
 * What one sorted message does to the person's applications and interviews, in the transaction that
 * recorded it (T-728, T-847). Shared by the Gmail worker and the sorter of mail that comes to an
 * address of ours (T-1014), so that both move an application by the same rules and undo.
 */
import type { TraceOrigin } from '@autopilot/contracts';
import {
  findInvitationItem,
  insertInterviewItem,
  listOutcomeCandidates,
  recordEmailOutcome,
  recordInvitation,
  type EmailOutcomeResult,
  type Tx,
} from '@autopilot/db';
import type { EmailClassification } from '../classifier/classify.js';
import type { InterviewFacts } from '../scheduling/facts.js';
import type { Invitation } from '../scheduling/ics.js';
import { suggestKind } from '../scheduling/kind.js';
import { matchOutcome, type OutcomeHeaders } from './match.js';

export async function recordConsequences(
  tx: Tx,
  m: {
    readonly userId: string;
    /** Null when the message was recorded before: a replayed message is never matched twice (E4). */
    readonly eventId: string | null;
    readonly cls: EmailClassification;
    readonly headers: OutcomeHeaders;
    readonly interview: InterviewFacts | null;
    /** Read for the kind of interview (T-845), which is all that is kept of them. */
    readonly words: { readonly subject: string; readonly text: string };
    readonly invitation: Invitation | null;
    /** False only links the email to its application and moves nothing. */
    readonly live: boolean;
    readonly trace: TraceOrigin;
  },
): Promise<EmailOutcomeResult | null> {
  const { userId, eventId, invitation, trace } = m;
  const match =
    eventId === null
      ? null
      : matchOutcome(m.cls, m.headers, await listOutcomeCandidates(tx, userId));
  let outcome: EmailOutcomeResult | null = null;
  if (eventId !== null && match?.kind === 'transition')
    outcome = await recordEmailOutcome(tx, {
      userId,
      emailEventId: eventId,
      applicationId: match.applicationId,
      event: match.event,
      live: m.live,
      trace,
    });
  // T-847 AC 3: an invitation for a calendar event the person already has updates that item; it
  // never adds a second one. Only then is a new item made, from the interview request.
  let itemId =
    invitation === null
      ? null
      : ((await findInvitationItem(tx, userId, invitation.uid))?.itemId ?? null);
  if (eventId !== null && m.interview !== null && itemId === null)
    itemId = await insertInterviewItem(tx, {
      userId,
      emailEventId: eventId,
      applicationId: match?.kind === 'transition' ? match.applicationId : null,
      ...m.interview,
      kind: suggestKind(m.words.subject, m.words.text),
      trace,
    });
  if (invitation !== null && itemId !== null)
    await recordInvitation(tx, userId, itemId, {
      ...invitation,
      authenticated: m.cls.authenticated,
    });
  return outcome;
}
