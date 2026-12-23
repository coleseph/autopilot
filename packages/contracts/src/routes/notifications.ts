import { defineContract } from '../route';
import {
  PushSubscribeBody,
  PushSubscribed,
  PushUnsubscribeBody,
  PushUnsubscribed,
} from '../notifications';

/** Web push subscription routes (docs/design/T-717.md section 4). Preference routes follow in part 4. */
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
