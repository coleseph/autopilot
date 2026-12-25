/**
 * Server-side calls for the notification settings (T-717 part 4). The calls live in
 * `@autopilot/app-client/notifications`; web supplies its cookie transport through `call()`. The
 * push endpoint and keys are S2: they pass through a server action and are never logged here.
 */
import * as api from '@autopilot/app-client/notifications';
import type {
  NotificationPrefsViewValue,
  NotificationSettings,
} from '@autopilot/app-client/notifications';
import type { PushSubscribeInput, SetNotificationPrefsInput } from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type NotificationsDeps = SupportApiDeps;
export type { NotificationPrefsViewValue };

export function loadNotificationSettings(
  deps: NotificationsDeps,
): Promise<Outcome<NotificationSettings>> {
  return api.loadNotificationSettings((fn) => call(deps, fn));
}

export function savePrefs(
  deps: NotificationsDeps,
  body: SetNotificationPrefsInput,
): Promise<Outcome<NotificationPrefsViewValue>> {
  return api.savePrefs((fn) => call(deps, fn), body);
}

export function subscribePush(
  deps: NotificationsDeps,
  body: PushSubscribeInput,
): Promise<Outcome<true>> {
  return api.subscribePush((fn) => call(deps, fn), body);
}

export function unsubscribePush(deps: NotificationsDeps, endpoint: string): Promise<Outcome<true>> {
  return api.unsubscribePush((fn) => call(deps, fn), endpoint);
}
