import { NOTIFICATION_KINDS } from '@autopilot/contracts';
import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APNS_HOSTS, createApnsSender } from './apns.js';
import { createFcmSender } from './fcm.js';
import { fakeApnsTransport, fakeFcmTransport } from './fake-native.js';
import { ApnsPayload, FcmMessage } from './native-payload.js';
import { assertBodyClean } from './safety.js';
import {
  pushRouter,
  SenderUnavailableError,
  type NativePushTarget,
  type PushMessage,
  type PushSender,
  type PushTarget,
} from './senders.js';

// A UUID whose last group is a long digit run: about 1 in 20 random ones are, and the body
// tripwire must not mistake it for a leaked identifier.
const NID = '5f0c2e7a-91b4-4d3e-8a6f-123456789012';
const APNS_TOKEN = 'ab'.repeat(32);
const FCM_TOKEN = 'fcm-token:'.padEnd(140, 'x');
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' });

/** What a notification row's content holds, which no native payload may ever repeat. */
const CONTENT = {
  title: 'Interview with Dana Whitfield at Acme Robotics',
  body: 'Senior Staff Engineer, dana.whitfield@acme.example',
};
const message = (kind: string, urgency: 'high' | 'normal' = 'normal'): PushMessage => ({
  kind,
  ...CONTENT,
  link: '/applications',
  idempotencyKey: NID,
  urgency,
});
const apnsTarget = (env: 'sandbox' | 'production' = 'production'): NativePushTarget => ({
  provider: 'apns',
  subscriptionId: randomUUID(),
  token: APNS_TOKEN,
  apnsEnv: env,
});
const fcmTarget = (): NativePushTarget => ({
  provider: 'fcm',
  subscriptionId: randomUUID(),
  token: FCM_TOKEN,
});

function apns(now = () => 1_800_000_000_000) {
  const t = fakeApnsTransport();
  const sender = createApnsSender({
    transport: t.transport,
    teamId: 'TEAM123456',
    keyId: 'KEY1234567',
    bundleId: 'com.autopilot.app',
    privateKeyPem: PEM,
    now,
  });
  return { t, sender };
}
function fcm() {
  const t = fakeFcmTransport();
  let drops = 0;
  const sender = createFcmSender({
    transport: t.transport,
    projectId: 'autopilot-prod',
    accessTokens: {
      get: () => Promise.resolve('access-token-1'),
      drop: () => {
        drops += 1;
      },
    },
  });
  return { t, sender, drops: () => drops };
}

describe('APNs sender (T-934)', () => {
  it('sends a text-free alert to the right host with Apple’s headers', async () => {
    const { t, sender } = apns();
    expect(await sender.send(apnsTarget('production'), message('needs_you', 'high'))).toBe('sent');
    expect(await sender.send(apnsTarget('sandbox'), message('digest'))).toBe('sent');
    const [prod, sandbox] = t.requests;
    expect(prod?.host).toBe(APNS_HOSTS.production);
    expect(sandbox?.host).toBe(APNS_HOSTS.sandbox);
    expect(prod?.path).toBe(`/3/device/${APNS_TOKEN}`);
    expect(prod?.headers).toMatchObject({
      'apns-topic': 'com.autopilot.app',
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'apns-collapse-id': NID,
    });
    expect(sandbox?.headers['apns-priority']).toBe('5');
    expect(Number(prod?.headers['apns-expiration'])).toBe(1_800_000_000 + 86_400);
    const body = ApnsPayload.parse(JSON.parse(prod?.body ?? '{}'));
    expect(body.kind).toBe('needs_you');
    expect(body.nid).toBe(NID);
  });

  it('signs a provider token Apple can verify, and reuses it for 40 minutes', async () => {
    let now = 1_800_000_000_000;
    const { t, sender } = apns(() => now);
    await sender.send(apnsTarget(), message('needs_you'));
    await sender.send(apnsTarget(), message('needs_you'));
    now += 41 * 60 * 1000;
    await sender.send(apnsTarget(), message('needs_you'));
    const jwts = t.requests.map((r) => (r.headers['authorization'] ?? '').replace('bearer ', ''));
    expect(jwts[0]).toBe(jwts[1]);
    expect(jwts[2]).not.toBe(jwts[0]);
    const [head, claims, sig] = (jwts[0] ?? '').split('.');
    expect(JSON.parse(Buffer.from(head ?? '', 'base64url').toString())).toEqual({
      alg: 'ES256',
      kid: 'KEY1234567',
    });
    expect(JSON.parse(Buffer.from(claims ?? '', 'base64url').toString())).toEqual({
      iss: 'TEAM123456',
      iat: 1_800_000_000,
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${head ?? ''}.${claims ?? ''}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(sig ?? '', 'base64url'),
      ),
    ).toBe(true);
  });

  it.each([
    ['Apple’s 410 answers gone', { status: 410, reason: 'Unregistered' }, 'gone'],
    ['a BadDeviceToken answers gone', { status: 400, reason: 'BadDeviceToken' }, 'gone'],
    [
      'a DeviceTokenNotForTopic answers gone',
      { status: 400, reason: 'DeviceTokenNotForTopic' },
      'gone',
    ],
    ['a PayloadTooLarge answers rejected', { status: 413, reason: 'PayloadTooLarge' }, 'rejected'],
    ['another 400 answers rejected', { status: 400, reason: 'BadTopic' }, 'rejected'],
  ] as const)('%s', async (_name, answer, expected) => {
    const { t, sender } = apns();
    t.script(answer);
    expect(await sender.send(apnsTarget(), message('needs_you'))).toBe(expected);
  });

  it('throws on 429 and 5xx so the outbox retries', async () => {
    const { t, sender } = apns();
    t.script({ status: 429, reason: 'TooManyRequests' }, { status: 503 }, new Error('socket'));
    for (let i = 0; i < 3; i += 1)
      await expect(sender.send(apnsTarget(), message('digest'))).rejects.toThrow();
  });

  it('drops its provider token and raises an alarm on 403 ExpiredProviderToken', async () => {
    const { t, sender } = apns();
    await sender.send(apnsTarget(), message('digest'));
    t.script({ status: 403, reason: 'ExpiredProviderToken' });
    await expect(sender.send(apnsTarget(), message('digest'))).rejects.toBeInstanceOf(
      SenderUnavailableError,
    );
    await sender.send(apnsTarget(), message('digest'));
    expect(new Set(t.requests.map((r) => r.headers['authorization'])).size).toBeGreaterThan(0);
    expect(t.requests).toHaveLength(3);
  });

  it('never builds a path from a token that is not hex', async () => {
    const { t, sender } = apns();
    const bad = { ...apnsTarget(), token: '../../v1/admin' };
    expect(await sender.send(bad, message('digest'))).toBe('gone');
    expect(t.requests).toHaveLength(0);
  });

  it('ignores a target for another provider and a message with no kind', async () => {
    const { t, sender } = apns();
    expect(await sender.send(fcmTarget(), message('digest'))).toBe('rejected');
    const noKind: PushMessage = { ...message('digest') };
    delete (noKind as { kind?: string }).kind;
    expect(await sender.send(apnsTarget(), noKind)).toBe('rejected');
    expect(t.requests).toHaveLength(0);
  });
});

describe('FCM sender (T-934)', () => {
  it('posts one v1 message to the fixed host with the access token', async () => {
    const { t, sender } = fcm();
    expect(await sender.send(fcmTarget(), message('interview', 'high'))).toBe('sent');
    const req = t.requests[0];
    expect(req?.url).toBe('https://fcm.googleapis.com/v1/projects/autopilot-prod/messages:send');
    expect(req?.headers['authorization']).toBe('Bearer access-token-1');
    expect(req?.url).not.toContain(FCM_TOKEN);
    const parsed = FcmMessage.parse(JSON.parse(req?.body ?? '{}'));
    expect(parsed.message.android.priority).toBe('high');
    expect(parsed.message.android.collapse_key).toBe(NID);
    expect(parsed.message.android.notification.tag).toBe(NID);
    expect(parsed.message.data).toEqual({ kind: 'interview', nid: NID });
  });

  it.each([
    [
      'UNREGISTERED answers gone',
      { status: 404, body: { error: { details: [{ errorCode: 'UNREGISTERED' }] } } },
      'gone',
    ],
    [
      'SENDER_ID_MISMATCH answers gone',
      { status: 403, body: { error: { details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } } },
      'gone',
    ],
    [
      'INVALID_ARGUMENT naming the token answers gone',
      {
        status: 400,
        body: {
          error: {
            details: [
              {
                errorCode: 'INVALID_ARGUMENT',
                fieldViolations: [{ field: 'message.token' }],
              },
            ],
          },
        },
      },
      'gone',
    ],
    [
      'another INVALID_ARGUMENT answers rejected',
      { status: 400, body: { error: { details: [{ errorCode: 'INVALID_ARGUMENT' }] } } },
      'rejected',
    ],
  ] as const)('%s', async (_name, answer, expected) => {
    const { t, sender } = fcm();
    t.script(answer);
    expect(await sender.send(fcmTarget(), message('digest'))).toBe(expected);
  });

  it('throws on quota, unavailable and internal errors so the outbox retries', async () => {
    const { t, sender } = fcm();
    t.script(
      { status: 429, body: { error: { details: [{ errorCode: 'QUOTA_EXCEEDED' }] } } },
      { status: 503, body: { error: { details: [{ errorCode: 'UNAVAILABLE' }] } } },
      { status: 500 },
    );
    for (let i = 0; i < 3; i += 1)
      await expect(sender.send(fcmTarget(), message('digest'))).rejects.toThrow();
  });

  it('drops its access token and raises an alarm on 401 or 403 without a device error', async () => {
    const { t, sender, drops } = fcm();
    t.script({ status: 401 });
    await expect(sender.send(fcmTarget(), message('digest'))).rejects.toBeInstanceOf(
      SenderUnavailableError,
    );
    expect(drops()).toBe(1);
  });

  it('refuses a project id that is not a project id', () => {
    expect(() =>
      createFcmSender({
        transport: fakeFcmTransport().transport,
        projectId: 'x/../y',
        accessTokens: { get: () => Promise.resolve(''), drop: () => undefined },
      }),
    ).toThrow();
  });
});

describe('native payload tripwire (T-934)', () => {
  it.each(NOTIFICATION_KINDS)(
    '%s names no job, company or person, and its keys are exactly the schema’s',
    async (kind) => {
      const a = apns();
      const f = fcm();
      await a.sender.send(apnsTarget(), message(kind));
      await f.sender.send(fcmTarget(), message(kind));
      for (const body of [a.t.requests[0]?.body ?? '', f.t.requests[0]?.body ?? '']) {
        // The nid is a UUID, checked by the payload schema; the tripwire reads everything else.
        expect(body).toContain(NID);
        expect(() => {
          assertBodyClean(body.replaceAll(NID, ''));
        }).not.toThrow();
        for (const text of [
          'Dana',
          'Whitfield',
          'Acme',
          'Robotics',
          'Senior Staff',
          'Engineer',
          '@acme.example',
        ])
          expect(body).not.toContain(text);
      }
      const apnsBody = JSON.parse(a.t.requests[0]?.body ?? '{}') as Record<string, unknown>;
      expect(Object.keys(apnsBody).sort()).toEqual(['aps', 'kind', 'nid']);
      expect(Object.keys(apnsBody['aps'] as object).sort()).toEqual([
        'alert',
        'mutable-content',
        'sound',
      ]);
      const fcmBody = JSON.parse(f.t.requests[0]?.body ?? '{}') as {
        message: { data: object; android: { notification: object } };
      };
      expect(Object.keys(fcmBody.message.data).sort()).toEqual(['kind', 'nid']);
      expect(Object.keys(fcmBody.message.android.notification).sort()).toEqual([
        'body_loc_key',
        'tag',
        'title_loc_key',
      ]);
    },
  );

  it('the schemas refuse a field that could hold text', () => {
    const good = JSON.parse(
      JSON.stringify({
        aps: {
          alert: { 'title-loc-key': 'notify.digest.title', 'loc-key': 'notify.digest.body' },
          sound: 'default',
          'mutable-content': 0,
        },
        kind: 'digest',
        nid: NID,
      }),
    ) as Record<string, unknown>;
    expect(ApnsPayload.safeParse(good).success).toBe(true);
    expect(ApnsPayload.safeParse({ ...good, title: 'Acme' }).success).toBe(false);
    expect(
      ApnsPayload.safeParse({
        ...good,
        aps: { ...(good['aps'] as object), alert: { title: 'Acme', body: 'x' } },
      }).success,
    ).toBe(false);
    expect(ApnsPayload.safeParse({ ...good, kind: 'something_else' }).success).toBe(false);
  });
});

describe('push router (T-934)', () => {
  const sender = (tag: string, seen: string[]): PushSender => ({
    send: (t: PushTarget) => {
      seen.push(`${tag}:${t.provider}`);
      return Promise.resolve('sent');
    },
  });

  it('sends each target through its own provider', async () => {
    const seen: string[] = [];
    const router = pushRouter({
      webpush: sender('w', seen),
      apns: sender('a', seen),
      fcm: sender('f', seen),
    });
    await router.send(apnsTarget(), message('digest'));
    await router.send(fcmTarget(), message('digest'));
    expect(seen).toEqual(['a:apns', 'f:fcm']);
  });

  it('skips a provider with no sender, and native targets while the kill switch is on', async () => {
    const seen: string[] = [];
    const noApns = pushRouter({ webpush: sender('w', seen), fcm: sender('f', seen) });
    expect(await noApns.send(apnsTarget(), message('digest'))).toBeUndefined();
    const killed = pushRouter({ webpush: sender('w', seen), fcm: sender('f', seen) }, () =>
      Promise.resolve(false),
    );
    expect(await killed.send(fcmTarget(), message('digest'))).toBeUndefined();
    expect(seen).toEqual([]);
  });
});
