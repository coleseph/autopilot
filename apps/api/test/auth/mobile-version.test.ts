/**
 * T-914: the minimum phone-app version. A phone call below the minimum, or with no version once
 * a minimum is set, is refused with 426 on every route that takes a phone token, on the pairing
 * exchange and on the refresh. Mirrors the extension's test in extension.test.ts.
 */
import { MOBILE_PLATFORM_HEADER, MOBILE_VERSION_HEADER } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { createMobileVersionGate, type MobileMinVersions } from '../../src/auth/mobile-version';
import { errorCode, Jar, makeStack, request } from './flow';
import { me, pairPhone, proof, type Tokens } from './mobile-flow';

const app = (platform: string, version: string) => ({
  [MOBILE_PLATFORM_HEADER]: platform,
  [MOBILE_VERSION_HEADER]: version,
});

describe('minimum phone-app version (T-914)', () => {
  it('T-914, AC 1, 2: refuses API calls, refresh and pairing from builds below the minimum', async () => {
    let mins: MobileMinVersions = { ios: null, android: null };
    const stack = await makeStack(
      {},
      { mobileVersion: createMobileVersionGate(() => Promise.resolve(mins), { ttlMs: 0 }) },
    );
    const { tokens, device } = await pairPhone(stack);
    mins = { ios: '1.4.0', android: null };

    const call = (headers?: Record<string, string>) =>
      request(stack, new Jar(), 'GET', '/v1/auth/me', {
        bearer: tokens.accessToken,
        ...(headers ? { headers } : {}),
      });
    const old = await call(app('ios', '1.3.9'));
    expect(old.statusCode).toBe(426);
    expect(errorCode(old)).toBe('upgrade_required');
    expect((await call()).statusCode).toBe(426); // no version at all
    expect((await call(app('ios', '1.4.0'))).statusCode).toBe(200);
    expect((await call(app('android', '0.1.0'))).statusCode).toBe(200); // no Android minimum

    const refreshWith = (headers: Record<string, string>) =>
      request(stack, new Jar(), 'POST', '/v1/auth/mobile/refresh', {
        body: { refreshToken: tokens.refreshToken },
        headers: { ...headers, dpop: proof(stack, device, tokens.refreshToken) },
      });
    expect((await refreshWith(app('ios', '1.0.0'))).statusCode).toBe(426);
    // The refused refresh did not spend the token: the updated build can still use it.
    const ok = await refreshWith(app('ios', '1.4.1'));
    expect(ok.statusCode).toBe(200);
    expect(ok.json<Tokens>().accessToken).toBeTruthy();

    // The pairing exchange is refused before the code is spent.
    const pairingBefore = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
      body: {
        code: 'x'.repeat(43),
        codeVerifier: 'y'.repeat(43),
        installationId: '00000000-0000-4000-8000-000000000000',
        devicePublicJwk: device.jwk,
      },
      headers: app('ios', '1.0.0'),
    });
    expect(pairingBefore.statusCode).toBe(426);

    // Lowering the minimum lets an old build back in.
    mins = { ios: null, android: null };
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(200);
  });

  it('T-914: a web session is not a phone call and needs no version', async () => {
    let mins: MobileMinVersions = { ios: null, android: null };
    const stack = await makeStack(
      {},
      { mobileVersion: createMobileVersionGate(() => Promise.resolve(mins), { ttlMs: 0 }) },
    );
    const { web } = await pairPhone(stack);
    mins = { ios: '9.0.0', android: '9.0.0' };
    expect((await request(stack, web, 'GET', '/v1/auth/me')).statusCode).toBe(200);
  });
});
