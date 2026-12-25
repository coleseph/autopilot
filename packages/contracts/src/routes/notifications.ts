import { defineContract, withMobile } from '../route';
import {
  NotificationPrefsView,
  SetNotificationPrefsBody,
  VapidKeyView,
  PushSubscribeBody,
  PushSubscribed,
  PushUnsubscribeBody,
  PushUnsubscribed,
  NativePushRouteBody,
  NativePushOk,
  NativePushStatus,
} from '../notifications';

/** Web push subscription routes (docs/design/T-717.md section 4). Preferences and the VAPID key (part 4) follow. */
export const notificationsSubscribePush = defineContract({
  id: 'notifications.subscribePush',
  method: 'POST',
  path: '/v1/notifications/push',
  body: PushSubscribeBody,
  response: PushSubscribed,
  auth: { kind: 'authenticated', audiences: ['web'] },
  // The auth secret is encrypted with KMS before it is stored; that is I/O, so no open transaction.
  externalIo: true,
});

export const notificationsUnsubscribePush = defineContract({
  id: 'notifications.unsubscribePush',
  method: 'POST',
  path: '/v1/notifications/push/remove',
  body: PushUnsubscribeBody,
  response: PushUnsubscribed,
  auth: { kind: 'authenticated', audiences: ['web'] },
  // The service opens its own transaction, like subscribePush.
  externalIo: true,
});

export const notificationsGetPrefs = defineContract({
  id: 'notifications.getPrefs',
  method: 'GET',
  path: '/v1/notifications/prefs',
  response: NotificationPrefsView,
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
});

export const notificationsSetPrefs = defineContract({
  id: 'notifications.setPrefs',
  method: 'PUT',
  path: '/v1/notifications/prefs',
  body: SetNotificationPrefsBody,
  response: NotificationPrefsView,
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
});

export const notificationsVapidKey = defineContract({
  id: 'notifications.vapidKey',
  method: 'GET',
  path: '/v1/notifications/vapid-public-key',
  response: VapidKeyView,
  auth: { kind: 'authenticated', audiences: ['web'] },
  // Reads configuration only, so there is nothing to open a transaction for.
  externalIo: true,
});

/**
 * Native push (T-934 section 5). The phone registers its APNs or FCM token; mobile audience only,
 * and the pairing is the bearer's own, never a body field. The token is sealed with KMS before it
 * is stored (I/O, so no open transaction). The design said 204; the contract layer answers JSON,
 * so these return `{ ok: true }`.
 */
export const notificationsRegisterNativePush = defineContract({
  id: 'notifications.registerNativePush',
  method: 'PUT',
  path: '/v1/notifications/push/native',
  body: NativePushRouteBody,
  response: NativePushOk,
  auth: { kind: 'authenticated', audiences: ['mobile'] },
  externalIo: true,
});

export const notificationsRemoveNativePush = defineContract({
  id: 'notifications.removeNativePush',
  method: 'DELETE',
  path: '/v1/notifications/push/native',
  response: NativePushOk,
  auth: { kind: 'authenticated', audiences: ['mobile'] },
});

/** Whether this deployment can push to phones and whether this phone is registered. */
export const notificationsNativePushStatus = defineContract({
  id: 'notifications.nativePushStatus',
  method: 'GET',
  path: '/v1/notifications/push/native',
  response: NativePushStatus,
  auth: { kind: 'authenticated', audiences: ['mobile'] },
});
