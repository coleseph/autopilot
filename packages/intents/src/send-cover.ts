/**
 * The send-time check (T-955 sections 6 and 12). It is the one place that reads the approval and the
 * send facts together, inside the caller's transaction. The API runs it at the click; the draft
 * step runs it when it places an application (T-956 part 4), with the same lock:
 *
 * - `lockSendApproval` takes `SELECT ... FOR UPDATE` on the user's approval row. A withdrawal or a narrowing
 *   updates the same row, so it either commits first (and this send is refused) or waits until the caller's
 *   transaction, which records `submit_intent`, has committed (the send then counts under D10). Condition 1.
 * - the covered count for the day is read under that same lock, so two concurrent sends at limit minus one
 *   cannot both pass (condition 2).
 * - redemption of an extension permit (T-957) is this same call at its `submit_intent` step (condition 7).
 *
 * It never throws for a normal refusal; an unreadable fact set is "not covered". Nothing it reads is logged.
 */
import { SEND_APPROVAL_VERSION } from '@autopilot/contracts';
import { coversSend, type SendCoverage, type SendFacts } from '@autopilot/core';
import {
  loadSendFacts,
  lockSendApproval,
  widenCompanyIds,
  type SendFactRow,
  type Tx,
} from '@autopilot/db';
import { certifiesApplication, sendGroupOf } from './answer-groups.js';

function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** Maps one stored answer row to the fact `coversSend` reads: group by intent, never a value (condition 6). */
function fieldFact(row: SendFactRow): SendFacts['fields'][number] {
  const group = row.intent === null ? null : sendGroupOf(row.intent);
  return {
    group,
    certifies: row.intent !== null && certifiesApplication(row.intent),
    risky: row.risky,
    confirmed: row.confirmed,
  };
}

export async function checkSendCover(
  tx: Tx,
  userId: string,
  applicationId: string,
  now: Date,
): Promise<SendCoverage> {
  const approval = await lockSendApproval(tx, userId);
  if (approval === null) return { covered: false, reason: 'no_approval' };
  const raw = await loadSendFacts(tx, userId, applicationId, utcDayStart(now));
  if (raw === null) return { covered: false, reason: 'answer_group_not_covered' };
  return coversSend(
    {
      approvalId: approval.approvalId,
      status: approval.status,
      textVersion: approval.textVersion,
      // T-894 D4: an exclusion also covers every company with the same normalized name.
      scope: {
        ...approval.scope,
        excludedCompanyIds: await widenCompanyIds(tx, approval.scope.excludedCompanyIds),
      },
    },
    { ...raw, fields: raw.fields.map(fieldFact) },
    SEND_APPROVAL_VERSION,
  );
}
