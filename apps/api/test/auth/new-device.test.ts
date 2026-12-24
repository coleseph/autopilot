/**
 * T-510 CO-21: the new-device sign-in notice (docs/design/T-510-new-device.md D1, D3, D6, D7).
 * The callback sets `__Host-ap_device` only after every check passes, records the browser, and
 * queues a notice for a new one. The sign-up's own browser is silent; every other new browser is
 * reported, even on an account with no known devices.
 */
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../../src/auth/cookies';
import {
  DEVICE_COOKIE_MAX_AGE_S,
  deviceBrowser,
  deviceHash,
  deviceOs,
  presentedDeviceId,
} from '../../src/auth/devices';
import { deviceLabel } from '../../src/auth/audit';
import { deriveCounterSubkeys } from '../../src/auth/subkeys';
import { Jar, makeStack, person, request, signIn, type Stack } from './flow';

const deviceKey = (raw: string) => deriveCounterSubkeys(raw).device;

const CHROME_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SAFARI_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

const notices = (s: Stack) => s.auth.devices.outbox.filter((m) => m.topic === 'notify.new_sign_in');
const deviceAudits = (s: Stack) => s.auth.audit.events.filter((e) => e.name === 'auth.device.new');

function setCookieLine(
  res: { headers: Record<string, unknown> },
  name: string,
): string | undefined {
  const raw = res.headers['set-cookie'];
  const lines = Array.isArray(raw) ? (raw as string[]) : typeof raw === 'string' ? [raw] : [];
  return lines.find((l) => l.startsWith(`${name}=`));
}

describe('T-510 CO-21 device key and hash (D1)', () => {
  it('T-510: test for CO-21 derives K_device with HKDF and never uses the raw counter key', () => {
    const raw = 'counter-'.padEnd(32, 'x');
    const k = deviceKey(raw);
    expect(k).toHaveLength(32);
    expect(k.equals(Buffer.from(raw))).toBe(false);
    expect(deviceKey(raw).equals(k)).toBe(true);
    const id = 'A'.repeat(22);
    const withSubkey = Buffer.from(deviceHash(k, 'u1', id));
    const withRaw = createHmac('sha256', raw).update(`u1\u0000${id}`).digest();
    expect(withSubkey.equals(withRaw)).toBe(false);
  });

  it('binds the user id, so one browser id never matches another user', () => {
    const k = deviceKey('counter-'.padEnd(32, 'x'));
    const id = 'B'.repeat(22);
    expect(Buffer.from(deviceHash(k, 'u1', id)).equals(Buffer.from(deviceHash(k, 'u2', id)))).toBe(
      false,
    );
  });

  it.each([undefined, '', 'short', 'A'.repeat(23), `${'A'.repeat(21)}=`, `${'A'.repeat(21)}.`])(
    'treats a device cookie of %j as missing',
    (raw) => {
      expect(presentedDeviceId(raw)).toBeNull();
    },
  );

  it('reads the browser and OS as enums only', () => {
    expect([deviceBrowser(CHROME_WIN), deviceOs(CHROME_WIN)]).toEqual(['chrome', 'windows']);
    expect([deviceBrowser(SAFARI_IOS), deviceOs(SAFARI_IOS)]).toEqual(['safari', 'ios']);
    expect([deviceBrowser('curl/8'), deviceOs('curl/8')]).toEqual(['other', 'other']);
    expect(deviceLabel(CHROME_WIN)).toBe('Chrome on Windows');
  });
});

describe('T-510 CO-21 sign-in callback (D3, D6, D7)', () => {
  it('T-510: test for CO-21 sends no notice for the sign-up browser or a known browser', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    const res = await signIn(stack, jar, person(), 'magic_auth');
    expect(res.json<{ status: string }>().status).toBe('signed_in');
    const line = setCookieLine(res, COOKIE.device) ?? '';
    expect(line).toContain('HttpOnly');
    expect(line).toContain('Secure');
    expect(line).toContain('SameSite=Lax');
    expect(line).toContain(`Max-Age=${String(DEVICE_COOKIE_MAX_AGE_S)}`);
    expect(presentedDeviceId(jar.get(COOKIE.device))).not.toBeNull();
    expect(deviceAudits(stack).map((e) => e.detail)).toEqual(['sign_up']);

    await signIn(stack, jar, person(), 'magic_auth');
    expect(notices(stack)).toEqual([]);
    expect(deviceAudits(stack)).toHaveLength(1);
  });

  it('T-510: test for CO-21 sends one notice for a new browser, then none for the same browser', async () => {
    const stack = await makeStack();
    await signIn(stack, new Jar(), person(), 'magic_auth');
    const other = new Jar();
    const res = await signIn(stack, other, person(), 'magic_auth');
    expect(res.statusCode).toBe(200);
    expect(notices(stack)).toHaveLength(1);
    const [notice] = notices(stack);
    expect(notice?.payload).toEqual({
      userId: expect.any(String) as unknown,
      browser: 'other',
      os: 'other',
      signedInAtMs: stack.auth.now(),
      others: 0,
    });
    const audit = deviceAudits(stack).at(-1);
    expect(audit?.detail).toBe('notify');
    expect(audit?.subjectId).toEqual(expect.any(String));

    await signIn(stack, other, person(), 'magic_auth');
    expect(notices(stack)).toHaveLength(1);
  });

  it('notifies a new browser on an account with zero known devices (not a sign-up)', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'magic_auth');
    stack.auth.devices.rows.clear();
    await signIn(stack, new Jar(), person(), 'magic_auth');
    expect(notices(stack)).toHaveLength(1);
  });

  it('replaces a forged device cookie and counts the browser as new', async () => {
    const stack = await makeStack();
    await signIn(stack, new Jar(), person(), 'magic_auth');
    const jar = new Jar();
    jar.cookies.set(COOKIE.device, 'not a device id');
    await signIn(stack, jar, person(), 'magic_auth');
    expect(notices(stack)).toHaveLength(1);
    expect(presentedDeviceId(jar.get(COOKIE.device))).not.toBeNull();
  });

  it('T-510: test for CO-21 sets no device cookie on a failed callback', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    const start = await request(stack, jar, 'GET', '/v1/auth/sign-in');
    expect(start.statusCode).toBe(200);
    const res = await request(stack, jar, 'GET', '/v1/auth/callback?code=code_x&state=wrong');
    expect(res.statusCode).toBe(400);
    expect(setCookieLine(res, COOKIE.device)).toBeUndefined();
    expect(jar.get(COOKIE.device)).toBeUndefined();
    expect(stack.auth.devices.rows.size).toBe(0);
  });

  it('keeps the device cookie through sign-out, so signing back in sends nothing', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'magic_auth');
    const id = jar.get(COOKIE.device);
    expect((await request(stack, jar, 'POST', '/v1/auth/sign-out')).statusCode).toBe(200);
    expect(jar.get(COOKIE.session)).toBeUndefined();
    expect(jar.get(COOKIE.device)).toBe(id);
    await signIn(stack, jar, person(), 'magic_auth');
    expect(notices(stack)).toEqual([]);
  });

  it('T-510: test for CO-21 caps notices at 5 an hour and holds the 6th for a summary', async () => {
    const stack = await makeStack();
    await signIn(stack, new Jar(), person(), 'magic_auth');
    // The sign-up's own row counts toward the hour, as in the database; start a fresh window.
    stack.auth.advance(60 * 60_000 + 1);
    for (let i = 0; i < 6; i++) {
      await signIn(stack, new Jar(), person(), 'magic_auth');
      stack.auth.advance(60_000);
    }
    expect(notices(stack)).toHaveLength(5);
    const summaries = stack.auth.devices.outbox.filter(
      (m) => m.topic === 'notify.new_sign_in_summary',
    );
    expect(summaries).toHaveLength(1);
    expect(deviceAudits(stack).map((e) => e.detail)).toEqual([
      'sign_up',
      'notify',
      'notify',
      'notify',
      'notify',
      'notify',
      'held',
    ]);
    // After the window, the next new browser's notice reports the held one.
    stack.auth.advance(60 * 60_000);
    await signIn(stack, new Jar(), person(), 'magic_auth');
    expect(notices(stack).at(-1)?.payload).toMatchObject({ others: 1 });
  });
});
