/**
 * Calls for the notification settings (T-717 part 4), moved from
 * apps/web/src/lib/notifications-api.ts (T-905). The push endpoint and keys are S2: they pass
 * through to the API and are never logged here. The public one-click unsubscribe stays in web (it
 * carries no session).
 */
import {
  callRoute,
  notificationsGetPrefs,
  notificationsRegisterNativePush,
  notificationsRemoveNativePush,
  notificationsSetPrefs,
  notificationsSubscribePush,
  notificationsUnsubscribePush,
  notificationsVapidKey,
  type NativePushRegisterInput,
  type NotificationPrefsViewValue,
  type PushSubscribeInput,
  type SetNotificationPrefsInput,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { NotificationPrefsViewValue };

export interface NotificationSettings {
  readonly prefs: NotificationPrefsViewValue;
  /** Null while push is not set up for this deployment. */
  readonly vapidKey: string | null;
}

export function loadNotificationSettings(call: Call): Promise<Outcome<NotificationSettings>> {
  return call(async (opts) => {
    const [prefs, vapid] = await Promise.all([
      callRoute(notificationsGetPrefs, undefined, opts),
      callRoute(notificationsVapidKey, undefined, opts),
    ]);
    return { prefs, vapidKey: vapid.publicKey };
  });
}

export function savePrefs(
  call: Call,
  body: SetNotificationPrefsInput,
): Promise<Outcome<NotificationPrefsViewValue>> {
  return call((opts) => callRoute(notificationsSetPrefs, { body }, opts));
}

export function subscribePush(call: Call, body: PushSubscribeInput): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(notificationsSubscribePush, { body }, opts);
    return true as const;
  });
}

export function unsubscribePush(call: Call, endpoint: string): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(notificationsUnsubscribePush, { body: { endpoint } }, opts);
    return true as const;
  });
}

/**
 * The phone's APNs or FCM token (T-934, T-935). The token is S2: it goes in the body and nowhere
 * else, and the pairing comes from the bearer token. Idempotent on the server (PUT).
 */
export function registerNativePush(
  call: Call,
  body: NativePushRegisterInput,
): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(notificationsRegisterNativePush, { body }, opts);
    return true as const;
  });
}

/** Removes this phone's token, for sign-out. */
export function removeNativePush(call: Call): Promise<Outcome<true>> {
  return call(async (opts) => {
    await callRoute(notificationsRemoveNativePush, undefined, opts);
    return true as const;
  });
}
