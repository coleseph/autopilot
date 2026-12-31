/**
 * The `saved_search.notify` scheduled job (T-963 part 3). Finds the people with alerts due for an
 * email or a push, and for each one, in their own transaction, marks the due alerts as told and
 * queues one `notify.new_matches` per channel with the count only (never a search name, filter or
 * job). The notification pipeline then applies the person's preferences and quiet hours and puts the
 * one-click unsubscribe on every email.
 */
import { claimDueAlerts, enqueueOutbox, usersWithDueAlerts, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

/** People handled in one run; the rest are due again at the next. */
export const SAVED_SEARCH_NOTIFY_USERS = 500;

export interface SavedSearchNotifyDeps {
  readonly data: DataAccess;
  readonly now?: () => Date;
  readonly limit?: number;
}

export async function runSavedSearchNotify(
  deps: SavedSearchNotifyDeps,
  opts: { readonly signal?: AbortSignal } = {},
): Promise<{ readonly people: number; readonly queued: number }> {
  const now = (deps.now ?? (() => new Date()))();
  const trace = currentOrigin();
  const users = await deps.data.withSystemTx(
    { scope: 'saved_search_match', reason: 'find people with new matches to tell', trace },
    (tx) => usersWithDueAlerts(tx, now, deps.limit ?? SAVED_SEARCH_NOTIFY_USERS),
  );
  let queued = 0;
  for (const userId of users) {
    if (opts.signal?.aborted === true) break;
    queued += await deps.data.withSystemTx(
      { scope: 'notification_send', userId, reason: 'queue the new-matches notice', trace },
      async (tx) => {
        const counts = await claimDueAlerts(tx, userId, now);
        let n = 0;
        for (const channel of ['email', 'push'] as const) {
          const count = counts[channel];
          if (count === 0) continue;
          const added = await enqueueOutbox(tx, {
            userId,
            topic: 'notify.new_matches',
            payload: { userId, channel, count },
            trace,
            idempotencyKey: `new_matches:${userId}:${channel}:${now.toISOString()}`,
          });
          if (added) n += 1;
        }
        return n;
      },
    );
  }
  return { people: users.length, queued };
}
