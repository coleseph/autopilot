/** T-510 CO-8 part 3: the revoke CLI accepts only the two floors, a past time and a staff uuid. */
import { describe, expect, it } from 'vitest';
import { parseRevokeArgs } from './revoke.js';

const STAFF = '0b6f2b4e-1c1d-4d2e-9a43-6f5c0e7b8a90';
const NOW = new Date('2026-12-19T12:00:00.000Z');

describe('parseRevokeArgs', () => {
  it('parses --before now, an ISO time, --clear and status', () => {
    expect(parseRevokeArgs(['sessions', '--before', 'now', '--staff', STAFF], NOW)).toEqual({
      kind: 'set',
      key: 'sessions.not_before',
      at: NOW,
      staffId: STAFF,
    });
    expect(
      parseRevokeArgs(['pairings', '--before', '2026-12-19T09:30:00Z', '--staff', STAFF], NOW),
    ).toMatchObject({ key: 'pairings.not_before', at: new Date('2026-12-19T09:30:00Z') });
    expect(parseRevokeArgs(['pairings', '--clear', '--staff', STAFF], NOW)).toMatchObject({
      at: null,
    });
    expect(parseRevokeArgs(['status'], NOW)).toEqual({ kind: 'status' });
  });

  it('refuses unknown targets, bad or future times, a bad staff id and extra words', () => {
    expect(() => parseRevokeArgs(['users', '--before', 'now', '--staff', STAFF], NOW)).toThrow(
      'usage',
    );
    expect(() =>
      parseRevokeArgs(['sessions', '--before', 'yesterday', '--staff', STAFF], NOW),
    ).toThrow('--before');
    expect(() =>
      parseRevokeArgs(['sessions', '--before', '2026-12-20T00:00:00Z', '--staff', STAFF], NOW),
    ).toThrow('future');
    expect(() => parseRevokeArgs(['sessions', '--before', 'now', '--staff', 'bob'], NOW)).toThrow(
      '--staff',
    );
    expect(() => parseRevokeArgs(['sessions', '--clear', '--staff', STAFF, 'extra'], NOW)).toThrow(
      '--staff',
    );
    expect(() => parseRevokeArgs(['status', 'now'], NOW)).toThrow('usage');
  });
});
