/**
 * T-959 D9 (AC 3): the worker step behind a closed send route. The close definer queues one
 * `send_route.closed` row per user with a queued automatic send on that hiring system, in the
 * close's own transaction. This step moves each of that user's `auto_ready` applications there to
 * one click with `demote_lane` through `transition()` (reason `send_route_closed`, which placement
 * counts under the T-956 `rollout` category), then queues one notice with the count.
 *
 * The click gate already refuses these sends, because it reads the route again at every click;
 * this step makes the list tell the truth. If the route allows this user again by the time it
 * runs (re-opened under a new record), or another route is still open for them (T-957: the runner or
 * their own browser), nothing moves. Unused permits of a closed browser route are burnt either way. An application that already clicked is not
 * `auto_ready` any more and is left alone.
 */
import { InvalidTransitionError } from '@autopilot/core';
import {
  anySendRouteOpen,
  applyTransition,
  enqueueOutbox,
  revokeSendPermits,
  sendRouteAllows,
  type DataAccess,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { sql } from 'drizzle-orm';
import type { OutboxHandler } from '../workflows/dispatcher.js';

export const SEND_ROUTE_ACTOR = 'worker:send_route';

export function sendRouteClosedHandler(data: DataAccess): OutboxHandler<'send_route.closed'> {
  return async (message) => {
    const { userId, ats } = message.payload;
    await data.withSystemTx(
      { scope: 'workflow_step', userId, reason: 'send route closed', trace: currentOrigin() },
      async (tx) => {
        if (ats !== 'autopilot' && !(await sendRouteAllows(tx, ats, 'extension')).allowed)
          await revokeSendPermits(tx, userId, { ats });
        if (await anySendRouteOpen(tx, userId, ats)) return;
        const queued = await tx.execute<{ id: string }>(sql`
          SELECT id FROM applications
           WHERE user_id = ${userId} AND ats = ${ats} AND state = 'auto_ready' ORDER BY id`);
        let moved = 0;
        for (const { id } of queued.rows) {
          try {
            await applyTransition(tx, {
              applicationId: id,
              event: 'demote_lane',
              actor: SEND_ROUTE_ACTOR,
              reason: 'send_route_closed',
              trace: currentOrigin(),
            });
            moved += 1;
          } catch (err) {
            // It moved on its own (the click gate or the user got there first): nothing to demote.
            if (!(err instanceof InvalidTransitionError)) throw err;
          }
        }
        if (moved === 0) return;
        await enqueueOutbox(tx, {
          userId,
          topic: 'notify.send_route_paused',
          payload: { userId, ats, count: moved },
          trace: currentOrigin(),
          idempotencyKey: `notify.send_route_paused:${message.idempotencyKey}`,
        });
      },
    );
  };
}
