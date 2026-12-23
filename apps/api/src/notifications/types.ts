import type { PushSubscribeInput } from '@autopilot/contracts';

/** Web push subscriptions (docs/design/T-717.md section 4). Both calls open their own transactions. */
export interface NotificationsService {
  subscribePush(userId: string, input: PushSubscribeInput): Promise<{ id: string }>;
  unsubscribePush(userId: string, endpoint: string): Promise<{ removed: boolean }>;
}
