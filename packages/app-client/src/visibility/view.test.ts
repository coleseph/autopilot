import { describe, expect, it } from 'vitest';
import {
  BLOCK_WARNING,
  readBlocks,
  readFacts,
  readSeen,
  seenOf,
  VISIBILITY_FAILURE_TEXT,
  visibilityStatus,
} from './view.js';

describe('Visibility words and form reader (T-975)', () => {
  it('says where visibility stands, and why nobody sees the card yet', () => {
    const on = { status: 'active' as const, expiresAt: '2027-03-01T00:00:00.000Z' };
    expect(visibilityStatus({ ...on, heldReason: null })).toMatch(
      /until 2027-03-01.*find your anonymous card/u,
    );
    expect(visibilityStatus({ ...on, heldReason: 'too_few_in_group' })).toMatch(/too few people/u);
    expect(visibilityStatus({ ...on, heldReason: 'incomplete_profile' })).toMatch(
      /missing a role/u,
    );
    expect(visibilityStatus({ status: 'active', expiresAt: null, heldReason: null })).not.toMatch(
      /until/u,
    );
    expect(visibilityStatus({ status: 'expired', expiresAt: null, heldReason: null })).toMatch(
      /Ended/u,
    );
    expect(visibilityStatus({ status: 'withdrawn', expiresAt: null, heldReason: null })).toMatch(
      /stopped/u,
    );
    expect(visibilityStatus({ status: 'off', expiresAt: null, heldReason: null })).toMatch(
      /No employer/u,
    );
    expect(BLOCK_WARNING).toMatch(/cannot remove it/u);
    for (const text of Object.values(VISIBILITY_FAILURE_TEXT))
      expect(text.length).toBeGreaterThan(20);
  });

  it('reads ticked facts and block entries, and ignores anything else', () => {
    const f = new FormData();
    f.set('skills', 'on');
    f.set('region', 'off');
    expect(readFacts(f)).toEqual({
      skills: true,
      region: false,
      workModes: false,
      relocationOk: false,
      activeThisMonth: false,
    });
    const b = new FormData();
    b.set('block:018f0000-0000-7000-8000-0000000000a2', 'current_job');
    b.set('block:018f0000-0000-7000-8000-0000000000a3', 'nonsense');
    b.set('block:not-an-id', 'past_job');
    b.set('other', 'past_job');
    expect(readBlocks(b)).toEqual([
      { companyId: '018f0000-0000-7000-8000-0000000000a2', source: 'current_job' },
    ]);
  });

  it('T-975: what the screen showed travels as hidden fields and comes back the same', () => {
    const id = '018f0000-0000-7000-8000-0000000000a2';
    const seen = seenOf({
      status: 'active',
      blocks: [{ companyId: id, name: 'Acme', source: 'added' }],
    });
    expect(seen).toEqual({ status: 'active', blockedCompanyIds: [id] });
    const form = new Map<string, string>([
      ['seenStatus', 'active'],
      [`seen:${id}`, '1'],
      ['seen:not-an-id', '1'],
    ]);
    expect(readSeen(form)).toEqual(seen);
    expect(readSeen(new Map([['seenStatus', 'bogus']]))).toBeNull();
    expect(readSeen(new Map())).toBeNull();
  });
});
