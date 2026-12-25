import { describe, expect, it } from 'vitest';
import { setup, ID } from '../testing/section-setup.js';
import {
  deviceKindLabel,
  loadSecurity,
  revokeDevice,
  revokeOtherSessions,
  revokeSession,
} from './index.js';

describe('Security wording (T-931)', () => {
  it('names a device by kind and platform', () => {
    expect(deviceKindLabel({ kind: 'extension', platform: null })).toBe('Browser extension');
    expect(deviceKindLabel({ kind: 'phone', platform: 'ios' })).toBe('iPhone');
    expect(deviceKindLabel({ kind: 'phone', platform: 'android' })).toBe('Android phone');
    expect(deviceKindLabel({ kind: 'phone', platform: null })).toBe('Phone');
    expect(deviceKindLabel({ kind: 'phone' })).toBe('Phone');
  });
});

describe('Security through a Call (T-931)', () => {
  it('loads sessions, devices and the step-up state together', async () => {
    const { api, call } = setup();
    const res = await loadSecurity(call);
    expect(res).toMatchObject({
      ok: true,
      value: {
        sessions: [{ id: 's1' }],
        devices: [{ pairingId: ID, kind: 'phone' }],
        stepUpFresh: false,
      },
    });
    expect([...api.seen].sort()).toEqual([
      'GET /v1/auth/devices',
      'GET /v1/auth/me',
      'GET /v1/auth/sessions',
    ]);
  });

  it('removes a session, signs out the others, and removes a device', async () => {
    const { api, call } = setup();
    expect(await revokeSession(call, 's1')).toEqual({ ok: true, value: true });
    expect(await revokeOtherSessions(call)).toEqual({ ok: true, value: 2 });
    expect(await revokeDevice(call, ID)).toEqual({ ok: true, value: true });
    expect(api.seen).toEqual([
      'DELETE /v1/auth/sessions/s1',
      'POST /v1/auth/sessions/revoke-others',
      `DELETE /v1/auth/devices/${ID}`,
    ]);
  });
});
