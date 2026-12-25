import { describe, expect, it } from 'vitest';
import { createNativeSenders } from './native-boot.js';

const SECRETS = { send: () => Promise.reject(new Error('no secrets in this test')) } as never;
const FCM = {
  projectId: 'autopilot-test',
  audience:
    '//iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/autopilot-aws/providers/autopilot-workers',
  serviceAccount: 'fcm-sender@autopilot-test.iam.gserviceaccount.com',
  region: 'us-east-1',
  credentials: () => Promise.reject(new Error('credentials are only read on a send')),
};

describe('native sender boot (T-934)', () => {
  it('outside a deployed environment both providers are fakes and nothing warns', () => {
    const warned: string[] = [];
    const s = createNativeSenders({
      deployed: false,
      secrets: SECRETS,
      apnsSecretId: undefined,
      warn: (p) => warned.push(p),
    });
    expect(s.apns).toBeDefined();
    expect(s.fcm).toBeDefined();
    expect(warned).toEqual([]);
    s.close();
  });

  it('a deployed environment with no configuration has both providers off, with a warning each', () => {
    const warned: string[] = [];
    const s = createNativeSenders({
      deployed: true,
      secrets: SECRETS,
      apnsSecretId: undefined,
      warn: (p) => warned.push(p),
    });
    expect(s.apns).toBeUndefined();
    expect(s.fcm).toBeUndefined();
    expect(warned.sort()).toEqual(['apns', 'fcm']);
    s.close();
  });

  it('FCM is on only when project, audience and service account are all set', () => {
    for (const missing of ['projectId', 'audience', 'serviceAccount'] as const) {
      const warned: string[] = [];
      const s = createNativeSenders({
        deployed: true,
        secrets: SECRETS,
        apnsSecretId: 'autopilot/dev/notify-apns',
        fcm: { ...FCM, [missing]: undefined },
        warn: (p) => warned.push(p),
      });
      expect(s.fcm, missing).toBeUndefined();
      expect(warned, missing).toEqual(['fcm']);
      expect(s.apns).toBeDefined();
      s.close();
    }
    const warned: string[] = [];
    const s = createNativeSenders({
      deployed: true,
      secrets: SECRETS,
      apnsSecretId: 'autopilot/dev/notify-apns',
      fcm: FCM,
      warn: (p) => warned.push(p),
    });
    expect(s.fcm).toBeDefined();
    expect(warned).toEqual([]);
    s.close();
  });

  it('a malformed federation setting stops the boot instead of sending nowhere', () => {
    expect(() =>
      createNativeSenders({
        deployed: true,
        secrets: SECRETS,
        apnsSecretId: undefined,
        fcm: { ...FCM, audience: '//iam.googleapis.com/not-a-provider' },
        warn: () => undefined,
      }),
    ).toThrow('audience is malformed');
  });
});
