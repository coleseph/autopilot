/**
 * Web push subscribe and unsubscribe (T-717 part 3, docs/design/T-717.md sections 4 and 13).
 *
 * - The endpoint is checked against the push-host allow-list again here, whatever the contract said.
 * - The auth secret is encrypted under the notify key with context { user_id, subscription_id,
 *   purpose: 'push' }; only the workers role may decrypt it. KMS is I/O, so it runs outside any
 *   transaction (T-102). The endpoint and keys are S2: never logged, and audit rows carry only the
 *   subscription id.
 * - A user keeps at most MAX_PUSH_SUBSCRIPTIONS; subscribing past that evicts the oldest.
 */
import {
  AppError,
  MAX_PUSH_SUBSCRIPTIONS,
  parsePushEndpoint,
  type PushSubscribeInput,
} from '@autopilot/contracts';
import type { KeyManagementService } from '@autopilot/crypto';
import { uuidv7 } from '@autopilot/crypto';
import { pushSubscriptions, type Ciphertext, type Tx } from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import { and, asc, eq, inArray } from 'drizzle-orm';
import type { Database } from '../deps';
import type { NotificationsService } from './types';

export interface NotificationsServiceOptions {
  readonly db: Database;
  readonly kms: KeyManagementService;
  /** The notify key. Unset: push is unavailable and subscribing fails closed. */
  readonly notifyKeyId: string | undefined;
}

export function createNotificationsService(
  opts: NotificationsServiceOptions,
): NotificationsService {
  const { db, kms, notifyKeyId } = opts;
  return {
    async subscribePush(userId, input: PushSubscribeInput) {
      const url = parsePushEndpoint(input.endpoint);
      if (url === null) {
        throw new AppError('invalid_request', 'Invalid request', [
          { path: 'endpoint', code: 'not_allowed' },
        ]);
      }
      if (notifyKeyId === undefined) throw new AppError('unavailable', 'Push is not available');
      const id = uuidv7();
      const sealed = await kms.encrypt(notifyKeyId, Buffer.from(input.keys.auth, 'base64url'), {
        user_id: userId,
        subscription_id: id,
        purpose: 'push',
      });
      await db.withUserTx(userId, async (raw) => {
        const tx = raw as Tx;
        // The same browser subscribing again replaces its row instead of adding a second one.
        await tx
          .delete(pushSubscriptions)
          .where(
            and(
              eq(pushSubscriptions.userId, userId),
              eq(pushSubscriptions.endpoint, input.endpoint),
            ),
          );
        await tx.insert(pushSubscriptions).values({
          id,
          userId,
          endpoint: input.endpoint,
          p256dh: input.keys.p256dh,
          // A KMS blob, not a field cipher: it is opened only by the workers' notify decrypt.
          encAuthSecret: sealed as Ciphertext,
        });
        const rows = await tx
          .select({ id: pushSubscriptions.id })
          .from(pushSubscriptions)
          .where(eq(pushSubscriptions.userId, userId))
          .orderBy(asc(pushSubscriptions.createdAt), asc(pushSubscriptions.id));
        const evict = rows.slice(0, Math.max(0, rows.length - MAX_PUSH_SUBSCRIPTIONS));
        if (evict.length > 0) {
          await tx.delete(pushSubscriptions).where(
            inArray(
              pushSubscriptions.id,
              evict.map((r) => r.id),
            ),
          );
        }
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'notify.push_subscribed',
          target: { type: 'push_subscription', id },
        });
      });
      return { id };
    },

    async unsubscribePush(userId, endpoint) {
      return db.withUserTx(userId, async (raw) => {
        const tx = raw as Tx;
        const gone = await tx
          .delete(pushSubscriptions)
          .where(
            and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)),
          )
          .returning({ id: pushSubscriptions.id });
        for (const g of gone) {
          await writeAudit(tx, {
            userId,
            actor: `user:${userId}`,
            action: 'notify.push_unsubscribed',
            target: { type: 'push_subscription', id: g.id },
          });
        }
        return { removed: gone.length > 0 };
      });
    },
  };
}
