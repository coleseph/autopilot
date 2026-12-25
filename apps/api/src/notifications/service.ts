/**
 * Web push subscribe and unsubscribe, and notification preferences (T-717 parts 3 and 4,
 * docs/design/T-717.md sections 4, 8 and 13).
 *
 * - The endpoint is checked against the push-host allow-list again here, whatever the contract said.
 * - The auth secret is encrypted under the notify key with context { user_id, subscription_id,
 *   purpose: 'push' }; only the workers role may decrypt it. KMS is I/O, so it runs outside any
 *   transaction (T-102). The endpoint and keys are S2: never logged, and audit rows carry only the
 *   subscription id.
 * - A user keeps at most MAX_PUSH_SUBSCRIPTIONS web rows; subscribing past that evicts the oldest.
 *
 * Native push (T-934 section 5): a phone's APNs or FCM token is sealed under the same key with
 * context { user_id, subscription_id, purpose: 'push' } and keyed-hashed (K_notify HMAC) for the
 * cross-account claim. The pairing is the bearer's, passed in by the route; one row per pairing.
 */
import {
  AppError,
  MAX_PUSH_SUBSCRIPTIONS,
  parsePushEndpoint,
  resolveNotificationPrefs,
  storedNotificationPrefs,
  type NotificationPrefsViewValue,
  type NativePushRegisterInput,
  type PushSubscribeInput,
} from '@autopilot/contracts';
import type { KeyManagementService } from '@autopilot/crypto';
import { uuidv7 } from '@autopilot/crypto';
import {
  keyedHash,
  pushSubscriptions,
  userSettings,
  type Ciphertext,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Database } from '../deps';
import type { NotificationsService } from './types';

export interface NotificationsServiceOptions {
  readonly db: Database;
  readonly kms: KeyManagementService;
  /** The notify key. Unset: push is unavailable and subscribing fails closed. */
  readonly notifyKeyId: string | undefined;
  /** The VAPID public key the browser subscribes with. Public by design; unset until push is set up. */
  readonly vapidPublicKey?: string | undefined;
  /** K_notify versions, newest first: the device-token hash uses the first. Unset: native push is off. */
  readonly notifyHmacKeys?: readonly { readonly version: number; readonly key: Uint8Array }[];
  /** Prod only: a sandbox APNs token is refused there. */
  readonly production?: boolean;
}

/** The keyed hash of a device token (S2 H). Provider-scoped, so an APNs token never equals an FCM one. */
export function deviceTokenHash(key: Uint8Array, provider: string, token: string) {
  return keyedHash(key, `push-device-token/v1\n${provider}\n${token}`);
}

async function readPrefs(tx: Tx, userId: string): Promise<NotificationPrefsViewValue> {
  const [row] = await tx.select().from(userSettings).where(eq(userSettings.userId, userId));
  return resolveNotificationPrefs({
    notificationPrefs: row?.notificationPrefs,
    quietHours: row?.quietHours,
    timezone: row?.timezone ?? null,
  });
}

export function createNotificationsService(
  opts: NotificationsServiceOptions,
): NotificationsService {
  const { db, kms, notifyKeyId, vapidPublicKey, notifyHmacKeys, production } = opts;
  const hashKey = [...(notifyHmacKeys ?? [])].sort((a, b) => b.version - a.version)[0]?.key;
  const nativeAvailable = notifyKeyId !== undefined && hashKey !== undefined;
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
          // Native rows are capped by pairings, not by this limit (T-934).
          .where(
            and(
              eq(pushSubscriptions.userId, userId),
              or(isNull(pushSubscriptions.provider), eq(pushSubscriptions.provider, 'webpush')),
            ),
          )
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

    async registerNativePush(userId, pairingId, input: NativePushRegisterInput) {
      if (!nativeAvailable) throw new AppError('unavailable', 'Push is not available');
      if (input.provider === 'apns' && production === true && input.apnsEnv !== 'production') {
        throw new AppError('invalid_request', 'Invalid request', [
          { path: 'apnsEnv', code: 'not_allowed' },
        ]);
      }
      const id = uuidv7();
      const sealed = await kms.encrypt(notifyKeyId, Buffer.from(input.token, 'utf8'), {
        user_id: userId,
        subscription_id: id,
        purpose: 'push',
      });
      const hash = deviceTokenHash(hashKey, input.provider, input.token);
      return db.withUserTx(userId, async (raw) => {
        const tx = raw as Tx;
        // The caller's own live mobile pairing: the bearer proved it, this closes the race with a revoke.
        // FOR SHARE: a revoke (an UPDATE of these rows) that is mid-commit makes this wait and then
        // re-read, so a push row is never written for a pairing revoked in between.
        // Live: the caller's own mobile pairing, not revoked, and its family started after the
        // `pairings.not_before` floor (`ops:revoke pairings` sets a floor and no `revoked_at`).
        const live = await tx.execute(sql`
          SELECT 1 FROM extension_pairings ep
           WHERE ep.user_id = ${userId} AND ep.pairing_id = ${pairingId} AND ep.audience = 'mobile'
             AND ep.revoked_at IS NULL
             AND COALESCE((SELECT min(f.created_at) FROM extension_pairings f
                            WHERE f.refresh_family_id = ep.refresh_family_id), ep.created_at)
                 >= COALESCE((SELECT (ff.default_value #>> '{}')::timestamptz FROM feature_flags ff
                               WHERE ff.key = 'pairings.not_before'), '-infinity'::timestamptz)
           FOR SHARE OF ep`);
        if (live.rows.length === 0) throw new AppError('forbidden', 'Forbidden');
        // A phone handed to another account: the other account's row with this token goes (count only).
        const claimed = await tx.execute<{ n: number }>(
          sql`SELECT app_push_claim_native_token(${hash}) AS n`,
        );
        const moved = claimed.rows[0]?.n ?? 0;
        await tx.delete(pushSubscriptions).where(
          and(
            eq(pushSubscriptions.userId, userId),
            // This pairing's old token, and the same token on an older pairing of this user
            // (a reinstall): the claim function only removes other accounts' rows.
            or(
              eq(pushSubscriptions.pairingId, pairingId),
              eq(pushSubscriptions.deviceTokenHash, hash),
            ),
          ),
        );
        await tx.insert(pushSubscriptions).values({
          id,
          userId,
          provider: input.provider,
          pairingId,
          encDeviceToken: sealed as Ciphertext,
          deviceTokenHash: hash,
          apnsEnv: input.provider === 'apns' ? input.apnsEnv : null,
        });
        await writeAudit(tx, {
          userId,
          actor: `user:${userId}`,
          action: 'notify.push_native_registered',
          target: { type: 'push_subscription', id },
          reason: input.provider === 'apns' ? 'push_apns' : 'push_fcm',
        });
        if (moved > 0) {
          await writeAudit(tx, {
            userId,
            actor: `user:${userId}`,
            action: 'notify.push_token_moved',
            target: { type: 'push_subscription', id },
          });
        }
        return { ok: true as const };
      });
    },

    async removeNativePush(raw, userId, pairingId) {
      const tx = raw as Tx;
      {
        const gone = await tx
          .delete(pushSubscriptions)
          .where(
            and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.pairingId, pairingId)),
          )
          .returning({ id: pushSubscriptions.id });
        for (const g of gone) {
          await writeAudit(tx, {
            userId,
            actor: `user:${userId}`,
            action: 'notify.push_native_removed',
            target: { type: 'push_subscription', id: g.id },
          });
        }
        return { ok: true as const };
      }
    },

    async nativePushStatus(raw, userId, pairingId) {
      const registered = await (async () => {
        const rows = await (raw as Tx)
          .select({ id: pushSubscriptions.id })
          .from(pushSubscriptions)
          .where(
            and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.pairingId, pairingId)),
          )
          .limit(1);
        return rows.length > 0;
      })();
      return { available: nativeAvailable, registered };
    },

    getPrefs: (tx, userId) => readPrefs(tx as Tx, userId),

    async setPrefs(tx, userId, input) {
      const t = tx as Tx;
      const values = {
        notificationPrefs: storedNotificationPrefs(input),
        quietHours: input.quiet,
        timezone: input.timezone,
      };
      await t
        .insert(userSettings)
        .values({ userId, ...values })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { ...values, updatedAt: new Date() },
        });
      // The audit row names the change, never the values (the timezone is a location hint, S1).
      await writeAudit(t, {
        userId,
        actor: `user:${userId}`,
        action: 'notify.prefs_changed',
        target: { type: 'user', id: userId },
      });
      return readPrefs(t, userId);
    },

    vapidKey() {
      return { publicKey: vapidPublicKey ?? null };
    },
  };
}
