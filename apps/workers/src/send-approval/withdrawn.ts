/**
 * T-955 D9: the worker step behind "Stop automatic sending". The withdrawal already blocks every click, because
 * the send check reads the approval row again under its lock (D8); this step makes the list tell the truth:
 * every `auto_ready` application of the user goes back to review with `demote_lane`, through `transition()`,
 * so it shows as waiting for a click instead of still scheduled. The outbox delivers it within seconds, well
 * inside the 30 second limit of AC 2.
 *
 * An application that already clicked is not `auto_ready` any more and is left alone (D10). If the person
 * granted again before this ran, sends are checked at their click against the new approval, so nothing moves.
 */
import { SEND_APPROVAL_VERSION } from '@autopilot/contracts';
import { InvalidTransitionError } from '@autopilot/core';
import { applyTransition, readSendApproval, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { sql } from 'drizzle-orm';
import type { OutboxHandler } from '../workflows/dispatcher.js';

export function sendApprovalWithdrawnHandler(
  data: DataAccess,
): OutboxHandler<'send_approval.withdrawn'> {
  return async (message) => {
    const { userId } = message.payload;
    await data.withSystemTx(
      {
        scope: 'workflow_step',
        userId,
        reason: 'send approval withdrawn',
        trace: currentOrigin(),
      },
      async (tx) => {
        const approval = await readSendApproval(tx, userId);
        const active =
          approval !== null &&
          approval.status === 'active' &&
          approval.textVersion >= SEND_APPROVAL_VERSION;
        if (active) return;
        const queued = await tx.execute<{ id: string }>(sql`
          SELECT id FROM applications WHERE user_id = ${userId} AND state = 'auto_ready' ORDER BY id`);
        for (const { id } of queued.rows) {
          try {
            await applyTransition(tx, {
              applicationId: id,
              event: 'demote_lane',
              actor: 'worker:send_approval',
              reason: 'send_approval_withdrawn',
              trace: currentOrigin(),
            });
          } catch (err) {
            // It moved on its own (the click gate or the user got there first): nothing to demote.
            if (!(err instanceof InvalidTransitionError)) throw err;
          }
        }
      },
    );
  };
}
