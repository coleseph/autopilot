/**
 * The one file that imports expo-notifications (T-935 D9). Everything else in the app talks to the
 * `PushPort` interface. Device-only behaviour (the system prompt, the real token, channels, taps
 * on a killed app) is checked on the device list of T-937; the logic around it is tested through a
 * fake port in push-flow.test.ts.
 */
import { Linking, Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import type { DeviceToken, PushPort } from './push-flow';
import { KIND_INFO } from './kinds';
import type { OsPermission } from './permission';

const toPermission = (s: Notifications.NotificationPermissionsStatus): OsPermission =>
  s.granted
    ? 'granted'
    : s.canAskAgain || s.status === Notifications.PermissionStatus.UNDETERMINED
      ? 'undetermined'
      : 'denied';

const toToken = (t: { type: string; data: unknown }): DeviceToken | null => {
  if (typeof t.data !== 'string') return null;
  return { provider: t.type === 'ios' ? 'apns' : 'fcm', token: t.data };
};

/** Removing a listener that is already gone is not an error worth stopping for. */
function stop(sub: { remove: () => void }): void {
  try {
    sub.remove();
  } catch {
    // nothing to undo
  }
}

let handlerSet = false;

/** Foreground pushes are shown like background ones: banner and list, no sound, no badge change. */
function showForegroundPushes(): void {
  if (handlerSet) return;
  handlerSet = true;
  Notifications.setNotificationHandler({
    handleNotification: () =>
      Promise.resolve({
        shouldShowBanner: true,
        shouldShowList: true,
        shouldPlaySound: false,
        shouldSetBadge: false,
      }),
  });
}

export function expoPushPort(): PushPort {
  showForegroundPushes();
  return {
    permission: async () => toPermission(await Notifications.getPermissionsAsync()),
    request: async () =>
      toPermission(
        await Notifications.requestPermissionsAsync({
          ios: { allowAlert: true, allowBadge: true, allowSound: false },
        }),
      ),
    deviceToken: async () => toToken(await Notifications.getDevicePushTokenAsync()),
    onTokenChange(listener) {
      const sub = Notifications.addPushTokenListener((t) => {
        const token = toToken(t);
        if (token !== null) listener(token);
      });
      return () => {
        stop(sub);
      };
    },
    async setChannels() {
      if (Platform.OS !== 'android') return;
      const channels = new Set(Object.values(KIND_INFO).map((k) => k.channel));
      for (const id of channels) {
        await Notifications.setNotificationChannelAsync(id, {
          name: CHANNEL_NAMES[id],
          importance:
            id === 'account' || id === 'digest'
              ? Notifications.AndroidImportance.LOW
              : Notifications.AndroidImportance.DEFAULT,
        });
      }
    },
    setBadge: async (count) => {
      await Notifications.setBadgeCountAsync(count);
    },
    firstResponse() {
      try {
        const last = Notifications.getLastNotificationResponse();
        if (last === null) return Promise.resolve(null);
        Notifications.clearLastNotificationResponse();
        return Promise.resolve(last.notification.request.content.data);
      } catch {
        // A tap that cannot be read opens nothing; it never stops the app starting.
        return Promise.resolve(null);
      }
    },
    onResponse(listener) {
      const sub = Notifications.addNotificationResponseReceivedListener((r) => {
        listener(r.notification.request.content.data);
      });
      return () => {
        stop(sub);
      };
    },
    openSettings: () => Linking.openSettings(),
  };
}

/** Names shown in the system's notification settings; they say what, never who. */
const CHANNEL_NAMES = {
  needs_you: 'Needs you',
  interview: 'Interviews',
  status: 'Application updates',
  digest: 'Daily summary',
  computer: 'Ready on your computer',
  account: 'Account',
} as const;
