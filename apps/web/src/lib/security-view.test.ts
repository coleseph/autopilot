import { describe, expect, it } from 'vitest';
import {
  SECURITY_FAILURE_TEXT,
  asStepUpAction,
  hasOtherSessions,
  isSecurityNotice,
  methodLabel,
  orderDevices,
  orderSessions,
} from './security-view.js';
import { SETTINGS_PAGES } from './settings-pages.js';

const sess = (id: string, over: object = {}) => ({
  id,
  current: false,
  createdAt: '2026-12-19T00:00:00.000Z',
  lastActiveAt: '2026-12-19T01:00:00.000Z',
  authMethod: 'passkey' as const,
  device: 'Chrome on macOS',
  ipPrefix: '203.0.113.0/24',
  ...over,
});

describe('security view', () => {
  it('puts the current session first, then the most recently active', () => {
    const out = orderSessions([
      sess('a', { lastActiveAt: '2026-12-19T03:00:00.000Z' }),
      sess('b', { current: true, lastActiveAt: '2026-12-19T00:00:00.000Z' }),
      sess('c', { lastActiveAt: '2026-12-19T05:00:00.000Z' }),
    ]);
    expect(out.map((s) => s.id)).toEqual(['b', 'c', 'a']);
  });

  it('orders devices by last use', () => {
    const d = (id: string, last: string) => ({
      pairingId: id,
      kind: 'extension' as const,
      deviceLabel: 'x',
      pairedAt: '2026-12-01T00:00:00.000Z',
      lastRefreshAt: last,
    });
    expect(
      orderDevices([d('a', '2026-12-02T00:00:00.000Z'), d('b', '2026-12-03T00:00:00.000Z')]).map(
        (x) => x.pairingId,
      ),
    ).toEqual(['b', 'a']);
  });

  it('offers sign-out-all only when there is another session', () => {
    expect(hasOtherSessions([sess('a', { current: true })])).toBe(false);
    expect(hasOtherSessions([sess('a', { current: true }), sess('b')])).toBe(true);
  });

  it('has wording for every failure reason, including the step-up ones', () => {
    for (const r of [
      'signed_out',
      'step_up_required',
      'enroll_factor',
      'limit_reached',
      'invalid',
      'not_found',
      'unavailable',
    ] as const)
      expect(SECURITY_FAILURE_TEXT[r].length).toBeGreaterThan(10);
  });

  it('accepts only known notices and step-up actions from the address', () => {
    expect(isSecurityNotice('others_revoked')).toBe(true);
    expect(isSecurityNotice('<script>')).toBe(false);
    expect(isSecurityNotice('constructor')).toBe(false);
    expect(asStepUpAction('revoke_others')).toBe('revoke_others');
    expect(asStepUpAction('anything')).toBeUndefined();
  });

  it('labels every sign-in method', () => {
    expect(methodLabel('passkey')).toBe('Passkey');
    expect(methodLabel('magic_auth')).toBe('Email link');
  });

  it('lists the security page in the settings hub', () => {
    expect(SETTINGS_PAGES.map((p) => p.href)).toContain('/settings/security');
  });
});
