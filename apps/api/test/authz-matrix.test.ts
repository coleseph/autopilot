import { routeTable } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { missingFixtures, runMatrix } from './authz-matrix';
import { demoFixtures, fixtures } from './fixtures';
import { createTestAuth } from './auth-helpers';
import { demoTable, R1, testApp, USER_A, USER_B } from './helpers';

describe('authorization matrix', () => {
  it('every route x {owner, other, anonymous, extension, mobile, mobile_other} (real route table)', async () => {
    // Resources the fixtures point at belong to USER_A: a provider session and a paired device.
    const auth = createTestAuth();
    auth.provider.sessions.set(R1, {
      sid: R1,
      providerUserId: `idp-${USER_A}`,
      authTime: 0,
      authMethod: 'passkey',
      createdAt: 0,
      lastActiveAt: 0,
      ip: '203.0.113.9',
      userAgent: 'Mozilla/5.0 Chrome/130 Mac OS X',
    });
    auth.pairings.rows.push({
      userId: USER_A,
      hash: 'h',
      familyId: 'f',
      pairingId: R1,
      label: 'd',
      createdAt: auth.now(),
      expiresAt: auth.now() + 86_400_000,
    });
    for (const u of [USER_A, USER_B]) auth.provider.factors.set(`idp-${u}`, [{ id: 'totp-1' }]);
    // A phone's session routes find the provider user through the identity store (T-906).
    for (const u of [USER_A, USER_B]) auth.identities.byProvider.set(`idp-${u}`, u);
    const app = await testApp({ auth: auth.services }, {});
    expect(missingFixtures(routeTable, fixtures)).toEqual([]);
    expect(await runMatrix(app, routeTable, fixtures)).toEqual([]);
  });

  it('matrix logic holds for every policy kind (demo routes)', async () => {
    const app = await testApp();
    expect(await runMatrix(app, demoTable, demoFixtures)).toEqual([]);
  });

  it('fails when a non-public route has no fixture', () => {
    expect(missingFixtures(demoTable, {})).toEqual(['widgets.me', 'widgets.get', 'widgets.create']);
  });
});
