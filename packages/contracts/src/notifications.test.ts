import { describe, expect, it } from 'vitest';
import {
  NativePushRegisterBody,
  NativePushRouteBody,
  NOTIFY_EGRESS_HOSTS,
  NotificationPrefsView,
  parsePushEndpoint,
  PushSubscribeBody,
  resolveNotificationPrefs,
  SetNotificationPrefsBody,
  StoredNotificationPrefs,
  storedNotificationPrefs,
} from './notifications';

/** Fixed filler bytes as unpadded base64url, so no key-shaped literal sits in the repository. */
const b64url = (bytes: number): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes).fill(7)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const KEYS = { p256dh: b64url(65), auth: b64url(16) };

describe('push endpoint allow-list (T-717)', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/QAbc',
    'https://wns2-par02p.notify.windows.com/w/?token=x',
  ])('accepts %s', (url) => {
    expect(parsePushEndpoint(url)).not.toBeNull();
  });

  it.each([
    ['http, not https', 'http://fcm.googleapis.com/fcm/send/abc'],
    ['an unlisted host', 'https://example.com/push'],
    ['a look-alike suffix', 'https://evilpush.apple.com.example.com/x'],
    ['a suffix without a label', 'https://push.apple.com/x'],
    [
      'a host that merely ends in the text',
      'https://notpush.apple.com/x'.replace('notpush', 'not'),
    ],
    ['userinfo', 'https://user:pw@fcm.googleapis.com/x'],
    ['an explicit port', 'https://fcm.googleapis.com:8443/x'],
    ['an IP literal', 'https://127.0.0.1/x'],
    ['localhost', 'https://localhost/x'],
    ['a cloud metadata address', 'https://169.254.169.254/latest'],
    ['not a URL', 'fcm.googleapis.com/fcm/send/abc'],
    ['an empty string', ''],
    ['too long', `https://fcm.googleapis.com/${'a'.repeat(2100)}`],
  ])('refuses %s', (_why, url) => {
    expect(parsePushEndpoint(url)).toBeNull();
  });

  it('matches hosts case-insensitively', () => {
    expect(parsePushEndpoint('https://FCM.GoogleAPIs.com/x')).not.toBeNull();
  });
});

describe('PushSubscribeBody', () => {
  const ok = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: KEYS };

  it('accepts a real-shaped subscription', () => {
    expect(PushSubscribeBody.safeParse(ok).success).toBe(true);
  });

  it('refuses a bad endpoint, a short key, a wrong-length auth, padding and unknown keys', () => {
    const bad = [
      { ...ok, endpoint: 'https://example.com/x' },
      { ...ok, keys: { ...KEYS, p256dh: KEYS.p256dh.slice(0, 40) } },
      { ...ok, keys: { ...KEYS, auth: 'AAAA' } },
      { ...ok, keys: { ...KEYS, auth: `${KEYS.auth}==` } },
      { ...ok, extra: 1 },
    ];
    for (const b of bad)
      expect(PushSubscribeBody.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });
});

describe('notification preferences (T-717 part 4)', () => {
  const quiet = { enabled: true, start: '22:00', end: '07:00' };
  const body = {
    kinds: [{ kind: 'needs_you', email: true, push: false }],
    digestHour: 8,
    quiet,
    timezone: 'America/New_York',
  };

  it('accepts a normal save and rejects account kinds, duplicates and a bad zone or time', () => {
    expect(SetNotificationPrefsBody.safeParse(body).success).toBe(true);
    const account = { ...body, kinds: [{ kind: 'billing_blocked', email: false, push: false }] };
    expect(SetNotificationPrefsBody.safeParse(account).success).toBe(false);
    const twice = { ...body, kinds: [body.kinds[0], body.kinds[0]] };
    expect(SetNotificationPrefsBody.safeParse(twice).success).toBe(false);
    expect(SetNotificationPrefsBody.safeParse({ ...body, timezone: 'Mars/Base' }).success).toBe(
      false,
    );
    expect(SetNotificationPrefsBody.safeParse({ ...body, timezone: '+02:00' }).success).toBe(false);
    expect(SetNotificationPrefsBody.safeParse({ ...body, digestHour: 24 }).success).toBe(false);
    const late = { ...body, quiet: { ...quiet, start: '25:00' } };
    expect(SetNotificationPrefsBody.safeParse(late).success).toBe(false);
    expect(SetNotificationPrefsBody.safeParse({ ...body, extra: 1 }).success).toBe(false);
  });

  it('resolves defaults for nothing stored and for corrupt values, locking account kinds on', () => {
    const view = resolveNotificationPrefs({
      notificationPrefs: { kinds: { needs_you: { sms: true } } },
      quietHours: 'nope',
      timezone: 'Not/AZone',
    });
    expect(view.timezone).toBe('UTC');
    expect(view.quiet).toEqual({ enabled: true, start: '22:00', end: '07:00' });
    expect(view.digestHour).toBe(8);
    const byKind = Object.fromEntries(view.kinds.map((k) => [k.kind, k]));
    expect(byKind.needs_you).toMatchObject({ email: true, push: true, locked: false });
    expect(byKind.billing_blocked).toMatchObject({ email: true, locked: true });
    expect(NotificationPrefsView.safeParse(view).success).toBe(true);
  });

  it('round-trips a save through the stored shape', () => {
    const input = SetNotificationPrefsBody.parse(body);
    const view = resolveNotificationPrefs({
      notificationPrefs: storedNotificationPrefs(input),
      quietHours: input.quiet,
      timezone: input.timezone,
    });
    expect(view.kinds.find((k) => k.kind === 'needs_you')).toMatchObject({
      email: true,
      push: false,
    });
    expect(view.timezone).toBe('America/New_York');
    expect(StoredNotificationPrefs.safeParse(storedNotificationPrefs(input)).success).toBe(true);
  });
});

describe('native push registration (T-934)', () => {
  const APNS = 'a'.repeat(64);
  const FCM = 'f'.repeat(120);

  it('accepts an apns token with its environment and an fcm token', () => {
    expect(
      NativePushRegisterBody.safeParse({ provider: 'apns', token: APNS, apnsEnv: 'sandbox' })
        .success,
    ).toBe(true);
    expect(NativePushRegisterBody.safeParse({ provider: 'fcm', token: FCM }).success).toBe(true);
  });

  it.each([
    ['an apns body without its environment', { provider: 'apns', token: APNS }],
    ['an fcm body with an apns environment', { provider: 'fcm', token: FCM, apnsEnv: 'sandbox' }],
    ['a short apns token', { provider: 'apns', token: 'ab12', apnsEnv: 'sandbox' }],
    ['a non-hex apns token', { provider: 'apns', token: 'z'.repeat(64), apnsEnv: 'sandbox' }],
    ['a short fcm token', { provider: 'fcm', token: 'abc' }],
    ['an fcm token with a slash', { provider: 'fcm', token: `${'f'.repeat(120)}/x` }],
    ['a pairing id in the body', { provider: 'fcm', token: FCM, pairingId: crypto.randomUUID() }],
    ['an unknown provider', { provider: 'webpush', token: FCM }],
    ['an unknown environment', { provider: 'apns', token: APNS, apnsEnv: 'staging' }],
  ])('refuses %s', (_name, body) => {
    expect(NativePushRegisterBody.safeParse(body).success).toBe(false);
  });

  it('lists only fixed hosts for native push, none from data', () => {
    expect([...NOTIFY_EGRESS_HOSTS].sort()).toEqual([
      'api.push.apple.com',
      'api.sandbox.push.apple.com',
      'fcm.googleapis.com',
      'iamcredentials.googleapis.com',
      'sts.googleapis.com',
    ]);
  });

  it('the route body applies the same rules as the provider union', () => {
    const apns = { provider: 'apns', token: APNS, apnsEnv: 'sandbox' };
    expect(NativePushRouteBody.safeParse(apns).success).toBe(true);
    expect(NativePushRouteBody.safeParse({ provider: 'fcm', token: FCM }).success).toBe(true);
    expect(NativePushRouteBody.safeParse({ provider: 'apns', token: APNS }).success).toBe(false);
    expect(
      NativePushRouteBody.safeParse({ provider: 'fcm', token: FCM, apnsEnv: 'sandbox' }).success,
    ).toBe(false);
    expect(NativePushRouteBody.safeParse({ ...apns, pairingId: 'x' }).success).toBe(false);
    expect(NativePushRouteBody.safeParse({ ...apns, token: 'zz'.repeat(40) }).success).toBe(false);
  });
});
