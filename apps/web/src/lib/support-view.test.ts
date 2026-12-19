import { SUPPORT_SCOPES } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  DURATION_OPTIONS,
  SCOPE_COPY,
  SCOPE_OPTIONS,
  describeActivity,
  grantStatus,
  scopeLabels,
} from './support-view.js';
import { parseSetCookie } from './set-cookie.js';

const grant = (over: object = {}) => ({
  id: '3f0c2a64-6f5e-4f33-9d0e-0a6d1d1f3b11',
  scopes: ['account'] as ('account' | 'inbox_summary')[],
  ticketRef: null,
  createdAt: '2026-12-19T00:00:00.000Z',
  expiresAt: '2026-12-19T12:00:00.000Z',
  revokedAt: null,
  ...over,
});

describe('support access wording', () => {
  it('has copy for every scope the contract allows, saying what is never shown', () => {
    expect(Object.keys(SCOPE_COPY).sort()).toEqual([...SUPPORT_SCOPES].sort());
    expect(SCOPE_OPTIONS).toHaveLength(SUPPORT_SCOPES.length);
    for (const s of SUPPORT_SCOPES) expect(SCOPE_COPY[s].never.length).toBeGreaterThan(5);
  });

  it('offers exactly the contract durations', () => {
    expect(DURATION_OPTIONS.map((d) => d.value)).toEqual(['1h', '24h', '72h']);
  });

  it('classifies a grant as active, expired or revoked', () => {
    const now = new Date('2026-12-19T06:00:00.000Z');
    expect(grantStatus(grant(), now)).toBe('active');
    expect(grantStatus(grant(), new Date('2026-12-20T00:00:00.000Z'))).toBe('expired');
    expect(grantStatus(grant({ revokedAt: '2026-12-19T01:00:00.000Z' }), now)).toBe('revoked');
  });

  it('names scopes and tolerates unknown ones', () => {
    expect(scopeLabels(['account', 'inbox_summary'])).toBe('Account, Inbox sorting');
    expect(scopeLabels(['future_scope'])).toBe('Unknown');
  });

  it('describes history lines without an email', () => {
    const item = (action: string, scope: string | null) => ({
      id: '3f0c2a64-6f5e-4f33-9d0e-0a6d1d1f3b11',
      action,
      agent: 'Support agent #ab12cd34',
      scope,
      grantId: null,
      at: '2026-12-19T00:00:00.000Z',
    });
    expect(describeActivity(item('support.data.view', 'inbox_summary'))).toBe(
      'Support looked at your inbox sorting (Support agent #ab12cd34)',
    );
    expect(describeActivity(item('breakglass.use', null))).toContain('Emergency access');
    expect(describeActivity(item('something.else', null))).toContain('Support activity');
  });
});

describe('parseSetCookie', () => {
  it('parses an app cookie with its attributes', () => {
    expect(
      parseSetCookie(
        '__Host-ap_stepup=a%2Bb; Path=/; Max-Age=300; HttpOnly; Secure; SameSite=Strict',
      ),
    ).toEqual({
      name: '__Host-ap_stepup',
      value: 'a+b',
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      maxAge: 300,
    });
  });

  it('forces Secure, Path=/ and HttpOnly on a __Host- cookie whatever the header says', () => {
    expect(parseSetCookie('__Host-ap_csrf=tok; Path=/api; Max-Age=60')).toEqual({
      name: '__Host-ap_csrf',
      value: 'tok',
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: undefined,
      maxAge: 60,
    });
    expect(parseSetCookie('__Host-ap_session=x; Path=/a; Secure; SameSite=Lax')).toMatchObject({
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
    });
  });

  it('refuses cookies that are not the app’s own and malformed headers', () => {
    expect(parseSetCookie('other=1; Path=/')).toBeNull();
    expect(parseSetCookie('novalue')).toBeNull();
  });
});
