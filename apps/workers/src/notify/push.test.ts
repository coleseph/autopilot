import { createECDH, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { describe, expect, it } from 'vitest';
import { createWebPushSender, type PushTransport } from './push.js';
import { assertBodyClean } from './safety.js';
import { guardedPush, type PushMessage, type PushTarget } from './senders.js';

const GOOD = 'https://fcm.googleapis.com/fcm/send/device-1';
const MESSAGE: PushMessage = {
  title: 'A question needs you',
  body: 'One application is waiting on an answer.',
  link: '/',
  idempotencyKey: 'k1',
  urgency: 'high',
};
const target = (endpoint = GOOD): PushTarget => ({
  provider: 'webpush',
  subscriptionId: 's1',
  endpoint,
  p256dh: 'p',
  authSecret: 'a',
});

function recording(fail?: unknown) {
  const calls: {
    target: PushTarget;
    payload: string;
    urgency: string;
    ttl: number;
    timeout: number;
  }[] = [];
  const transport: PushTransport = (t, payload, o) => {
    calls.push({ target: t, payload, urgency: o.urgency, ttl: o.ttlSeconds, timeout: o.timeoutMs });
    return fail === undefined ? Promise.resolve() : Promise.reject(fail as Error);
  };
  return { calls, transport };
}
const status = (statusCode: number) => Object.assign(new Error('push failed'), { statusCode });

describe('web push sender (T-717 part 3)', () => {
  it('sends a minimal notice with urgency, a 24 h TTL and a short timeout', async () => {
    const r = recording();
    expect(await createWebPushSender(r.transport).send(target(), MESSAGE)).toBe('sent');
    const [call] = r.calls;
    expect(JSON.parse(call?.payload ?? '{}')).toEqual({
      title: MESSAGE.title,
      body: MESSAGE.body,
      link: '/',
    });
    expect([call?.urgency, call?.ttl, call?.timeout]).toEqual(['high', 86_400, 5000]);
  });

  it.each([
    'http://fcm.googleapis.com/x',
    'https://example.com/push',
    'https://169.254.169.254/latest',
    'https://fcm.googleapis.com:444/x',
    'https://user@fcm.googleapis.com/x',
  ])('never contacts %s and reports it gone so the row is deleted', async (endpoint) => {
    const r = recording();
    expect(await createWebPushSender(r.transport).send(target(endpoint), MESSAGE)).toBe('gone');
    expect(r.calls).toHaveLength(0);
  });

  it('404 and 410 mean gone; 413 is rejected without a retry', async () => {
    for (const [code, want] of [
      [404, 'gone'],
      [410, 'gone'],
      [413, 'rejected'],
    ] as const) {
      const r = recording(status(code));
      expect(await createWebPushSender(r.transport).send(target(), MESSAGE)).toBe(want);
    }
  });

  it('429, 5xx and network errors throw (the outbox retries) without the endpoint in the message', async () => {
    for (const fail of [status(429), status(503), new Error('socket hang up')]) {
      const r = recording(fail);
      const err = await createWebPushSender(r.transport)
        .send(target(), MESSAGE)
        .catch((e: unknown) => e as Error);
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain('fcm.googleapis.com');
      expect((err as Error).message).not.toContain('device-1');
      expect((err as Error).message).not.toContain('/fcm/send');
    }
  });

  it('the tripwire still runs before the transport', async () => {
    const r = recording();
    const sender = guardedPush(createWebPushSender(r.transport));
    await expect(
      sender.send(target(), { ...MESSAGE, body: 'Reply to a@example.test about your salary' }),
    ).rejects.toThrow();
    expect(r.calls).toHaveLength(0);
  });
});

/** RFC 8291 (aes128gcm) decrypt with the subscription's own keys, to read what the push service sees. */
function decryptAes128gcm(body: Buffer, uaPrivate: Buffer, uaPublic: Buffer, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const idLen = body[20] ?? 0;
  const asPublic = body.subarray(21, 21 + idLen);
  const cipher = body.subarray(21 + idLen);
  const ecdh = createECDH('prime256v1');
  ecdh.setPrivateKey(uaPrivate);
  const secret = ecdh.computeSecret(asPublic);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', secret, auth, info, 32));
  const cek = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
  );
  const nonce = Buffer.from(
    hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12),
  );
  const d = createDecipheriv('aes-128-gcm', cek, nonce, { authTagLength: 16 });
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  const end = plain.lastIndexOf(0x02);
  return plain.subarray(0, end).toString('utf8');
}

describe('the encrypted push body (T-717 section 7)', () => {
  it('opens with the subscription keys and passes the same tripwire as the other channels', () => {
    const ua = createECDH('prime256v1');
    const uaPublic = ua.generateKeys();
    const auth = randomBytes(16);
    const vapid = generateVAPIDKeys();
    const payload = JSON.stringify({
      title: MESSAGE.title,
      body: MESSAGE.body,
      link: MESSAGE.link,
    });
    const details = generateRequestDetails(
      {
        endpoint: GOOD,
        keys: { p256dh: uaPublic.toString('base64url'), auth: auth.toString('base64url') },
      },
      payload,
      {
        vapidDetails: { subject: 'mailto:ops@example.test', ...vapid },
        TTL: 86_400,
        contentEncoding: 'aes128gcm',
      },
    );
    const clear = decryptAes128gcm(details.body, ua.getPrivateKey(), uaPublic, auth);
    expect(JSON.parse(clear)).toEqual(JSON.parse(payload));
    expect(() => {
      assertBodyClean(clear);
    }).not.toThrow();
    // The ciphertext carries none of the notice text.
    expect(details.body.toString('latin1')).not.toContain('needs you');
  });
});
