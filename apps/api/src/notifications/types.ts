import type {
  NotificationPrefsViewValue,
  PushSubscribeInput,
  SetNotificationPrefsInput,
} from '@autopilot/contracts';

/** Web push subscriptions and notification preferences (docs/design/T-717.md sections 4 and 8). */
export interface NotificationsService {
  /** Opens its own transactions (KMS is I/O). */
  subscribePush(userId: string, input: PushSubscribeInput): Promise<{ id: string }>;
  unsubscribePush(userId: string, endpoint: string): Promise<{ removed: boolean }>;
  /** Stored values resolved with the delivery pipeline's defaults. Runs in the caller's transaction. */
  getPrefs(tx: unknown, userId: string): Promise<NotificationPrefsViewValue>;
  /** Replaces the prefs, quiet hours, digest hour and timezone, and audits the change. */
  setPrefs(
    tx: unknown,
    userId: string,
    input: SetNotificationPrefsInput,
  ): Promise<NotificationPrefsViewValue>;
  /** The VAPID public key, or null while push is not set up. */
  vapidKey(): { publicKey: string | null };
}
