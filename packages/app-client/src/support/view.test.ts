import { SUPPORT_SCOPES } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  DURATION_OPTIONS,
  FAILURE_TEXT,
  SCOPE_COPY,
  SCOPE_OPTIONS,
  describeActivity,
  grantStatus,
  scopeLabels,
} from './view.js';

const grant = (over: object = {}) => ({
  id: '3f0c2a64-6f5e-4f33-9d0e-0a6d1d1f3b11',
  scopes: ['account'] as ('account' | 'inbox_summary')[],
  ticketRef: null,
  createdAt: '2026-12-19T00:00:00.000Z',
  expiresAt: '2026-12-19T12:00:00.000Z',
  revokedAt: null,
  ...over,
});

describe('Support access wording (T-905)', () => {
  it('has a promise for every scope the contract lists, and the options follow it', () => {
    for (const s of SUPPORT_SCOPES) {
      expect(SCOPE_COPY[s].sees.length).toBeGreaterThan(10);
      expect(SCOPE_COPY[s].never.length).toBeGreaterThan(5);
    }
    expect(SCOPE_OPTIONS.map((o) => o.value)).toEqual([...SUPPORT_SCOPES]);
    expect(DURATION_OPTIONS.map((o) => o.value)).toEqual(['1h', '24h', '72h']);
  });

  it('says whether a grant is active, expired or revoked', () => {
    const now = new Date('2026-12-19T06:00:00.000Z');
    expect(grantStatus(grant(), now)).toBe('active');
    expect(grantStatus(grant(), new Date('2026-12-20T00:00:00.000Z'))).toBe('expired');
    expect(grantStatus(grant({ revokedAt: '2026-12-19T01:00:00.000Z' }), now)).toBe('revoked');
  });

  it('names scopes, and anything unknown as Unknown', () => {
    expect(scopeLabels(['account', 'inbox_summary'])).toBe('Account, Inbox sorting');
    expect(scopeLabels(['made_up'])).toBe('Unknown');
  });

  it('describes activity without staff details, and has a text for every failure', () => {
    const item = (over: object) => ({
      at: '2026-12-19T00:00:00.000Z',
      action: 'support.data.view',
      scope: 'account',
      agent: null,
      ...over,
    });
    expect(describeActivity(item({}) as never)).toBe('Support looked at your account');
    expect(describeActivity(item({ agent: 'A. B.' }) as never)).toBe(
      'Support looked at your account (A. B.)',
    );
    expect(describeActivity(item({ action: 'nope', scope: null }) as never)).toBe(
      'Support activity',
    );
    expect(Object.keys(FAILURE_TEXT)).toContain('step_up_required');
  });
});
