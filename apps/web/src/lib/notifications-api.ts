/**
 * Server-side calls for the notification settings (T-717 part 4). Like every other page, each call
 * goes through the API with the visitor's own cookies and CSRF token; the API decides what the user
 * may change. The push endpoint and keys are S2: they pass through a server action and are never
 * logged here.
 */
import {
  callRoute,
  notificationsGetPrefs,
  notificationsSetPrefs,
  notificationsSubscribePush,
  notificationsUnsubscribePush,
  notificationsVapidKey,
  type NotificationPrefsViewValue,
  type PushSubscribeInput,
  type SetNotificationPrefsInput,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type NotificationsDeps = SupportApiDeps;
export type { NotificationPrefsViewValue };

export interface NotificationSettings {
  readonly prefs: NotificationPrefsViewValue;
  /** Null while push is not set up for this deployment. */
  readonly vapidKey: string | null;
}

export function loadNotificationSettings(
  deps: NotificationsDeps,
): Promise<Outcome<NotificationSettings>> {
  return call(deps, async (opts) => {
    const [prefs, vapid] = await Promise.all([
      callRoute(notificationsGetPrefs, undefined, opts),
      callRoute(notificationsVapidKey, undefined, opts),
    ]);
    return { prefs, vapidKey: vapid.publicKey };
  });
}

export function savePrefs(
  deps: NotificationsDeps,
  body: SetNotificationPrefsInput,
): Promise<Outcome<NotificationPrefsViewValue>> {
  return call(deps, (opts) => callRoute(notificationsSetPrefs, { body }, opts));
}

export function subscribePush(
  deps: NotificationsDeps,
  body: PushSubscribeInput,
): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(notificationsSubscribePush, { body }, opts);
    return true as const;
  });
}

export function unsubscribePush(deps: NotificationsDeps, endpoint: string): Promise<Outcome<true>> {
  return call(deps, async (opts) => {
    await callRoute(notificationsUnsubscribePush, { body: { endpoint } }, opts);
    return true as const;
  });
}
