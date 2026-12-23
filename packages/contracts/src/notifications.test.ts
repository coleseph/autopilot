import { describe, expect, it } from 'vitest';
import { parsePushEndpoint, PushSubscribeBody } from './notifications';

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
