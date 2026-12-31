import type { PermissionPlan } from './permission';

/** Settings > Notifications > Push on this device (T-935 D2): what each permission state says. */
export const PUSH_SETTINGS_COPY = {
  title: 'Push on this device',
  unavailable: 'Push is not available in this version of the app.',
  waiting:
    'Not turned on yet. Autopilot asks the first time a notification would help you, and only once.',
  notConnected: 'Allowed, but not connected yet. Autopilot tries again each time you open the app.',
  on: 'On. This phone gets a push when something needs you.',
  blockedTitle: 'Notifications are off for Autopilot on this phone.',
  blockedSteps:
    'To turn them on, open your phone settings, choose Autopilot, then Notifications, and allow them. Autopilot will not ask again by itself.',
  openSettings: 'Open phone settings',
} as const;

export type PushSection = 'unavailable' | 'waiting' | 'on' | 'notConnected' | 'blocked';

/** `connected` is whether the server took this phone's token, not only that the system allows push. */
export function pushSection(plan: PermissionPlan | null, connected: boolean): PushSection {
  if (plan === null) return 'unavailable';
  if (plan.action === 'register') return connected ? 'on' : 'notConnected';
  if (plan.action === 'show_how_to_enable') return 'blocked';
  return 'waiting';
}
