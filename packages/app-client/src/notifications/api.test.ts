import { describe, expect, it } from 'vitest';
import { setup } from '../testing/section-setup.js';
import {
  loadNotificationSettings,
  registerNativePush,
  removeNativePush,
  savePrefs,
  subscribePush,
  unsubscribePush,
} from './index.js';

/** An all-zero key of n bytes in base64url, built at run time so no key-shaped literal sits in the source. */
const b64url = (n: number): string => 'A'.repeat(Math.ceil((n * 8) / 6));

describe('Notification settings through a Call (T-905)', () => {
  it('loads prefs with the push key, saves prefs, and subscribes and removes a push endpoint', async () => {
    const { api, call } = setup();
    expect(await loadNotificationSettings(call)).toMatchObject({
      ok: true,
      value: { vapidKey: 'vapid-public', prefs: { digestHour: 8 } },
    });
    expect(
      await savePrefs(call, {
        kinds: [{ kind: 'needs_you', email: true, push: false }],
        digestHour: 8,
        quiet: { enabled: false, start: '22:00', end: '07:00' },
        timezone: 'America/New_York',
      }),
    ).toMatchObject({ ok: true });
    expect(
      await subscribePush(call, {
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys: {
          p256dh: b64url(65),
          auth: b64url(16),
        },
      }),
    ).toEqual({ ok: true, value: true });
    expect(await unsubscribePush(call, 'https://fcm.googleapis.com/fcm/send/abc')).toEqual({
      ok: true,
      value: true,
    });
    expect(api.seen).toEqual([
      'GET /v1/notifications/prefs',
      'GET /v1/notifications/vapid-public-key',
      'PUT /v1/notifications/prefs',
      'POST /v1/notifications/push',
      'POST /v1/notifications/push/remove',
    ]);
  });
});

describe('Native push registration through a Call (T-935)', () => {
  it('T-935 part 2: registers this phone token and removes it again', async () => {
    const { api, call } = setup();
    const token = 'ab'.repeat(32);
    expect(await registerNativePush(call, { provider: 'apns', token, apnsEnv: 'sandbox' })).toEqual(
      { ok: true, value: true },
    );
    expect(await removeNativePush(call)).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      'PUT /v1/notifications/push/native',
      'DELETE /v1/notifications/push/native',
    ]);
  });
});
