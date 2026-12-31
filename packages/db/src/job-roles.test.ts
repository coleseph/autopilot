import { describe, expect, it } from 'vitest';
import { authorityTier, chooseRoleState, type AuthorityTier, type RoleCopy } from './role-state.js';

const copy = (
  id: string,
  tier: AuthorityTier,
  o: { closed?: boolean; lastSeenMs?: number } = {},
): RoleCopy => ({ id, tier, closed: o.closed ?? false, lastSeenMs: o.lastSeenMs ?? 1000 });

describe('T-961 D3 authority tier', () => {
  const own = { lane: 'ats_feed', boardCompanyId: 'c1', companyId: 'c1', existing: null };

  it('a board of the posting company on its own hiring system is company_site', () => {
    expect(authorityTier(own)).toBe('company_site');
    expect(authorityTier({ ...own, lane: 'company_site' })).toBe('company_site');
  });

  it('an aggregator board is job_board even when it names the same company', () => {
    expect(authorityTier({ ...own, lane: 'job_board' })).toBe('job_board');
  });

  it('a board of another company, or no board, is job_board', () => {
    expect(authorityTier({ ...own, boardCompanyId: 'c2' })).toBe('job_board');
    expect(authorityTier({ ...own, boardCompanyId: null })).toBe('job_board');
    expect(authorityTier({ ...own, lane: null })).toBe('job_board');
    expect(authorityTier({ ...own, companyId: null, boardCompanyId: null })).toBe('job_board');
  });

  it('an employer tier already written is kept, and nothing else is ever employer', () => {
    expect(authorityTier({ ...own, lane: 'job_board', existing: 'employer_posted' })).toBe(
      'employer_posted',
    );
    expect(authorityTier({ ...own, existing: 'employer_claimed' })).toBe('employer_claimed');
    expect(authorityTier({ ...own, existing: 'bogus' })).toBe('company_site');
  });
});

describe('T-961 D3 primary copy and openness', () => {
  it('the open copy with the highest tier is primary', () => {
    const s = chooseRoleState([
      copy('a', 'job_board'),
      copy('b', 'company_site'),
      copy('c', 'employer_claimed'),
    ]);
    expect(s).toEqual({ primaryId: 'c', open: true });
  });

  it('a tie goes to the copy seen most recently, then to the lower id', () => {
    expect(
      chooseRoleState([
        copy('a', 'company_site', { lastSeenMs: 1 }),
        copy('b', 'company_site', { lastSeenMs: 2 }),
      ]).primaryId,
    ).toBe('b');
    expect(chooseRoleState([copy('b', 'job_board'), copy('a', 'job_board')]).primaryId).toBe('a');
  });

  it('a closed higher-tier copy is not primary while a lower one is open, and the role is closed', () => {
    const s = chooseRoleState([
      copy('a', 'company_site', { closed: true }),
      copy('b', 'job_board'),
    ]);
    expect(s.open).toBe(false);
    expect(s.primaryId).toBe('b');
  });

  it('the role stays open while any copy in the top tier is open', () => {
    const s = chooseRoleState([
      copy('a', 'company_site', { closed: true }),
      copy('b', 'company_site'),
      copy('c', 'job_board'),
    ]);
    expect(s).toEqual({ primaryId: 'b', open: true });
  });

  it('with every copy closed the best copy stays primary and the role is closed', () => {
    const s = chooseRoleState([
      copy('a', 'job_board', { closed: true }),
      copy('b', 'company_site', { closed: true }),
    ]);
    expect(s).toEqual({ primaryId: 'b', open: false });
  });

  it('a role with no copies has no primary and is closed', () => {
    expect(chooseRoleState([])).toEqual({ primaryId: null, open: false });
  });
});

describe('T-894 AC 2 authority tier of an unconfirmed board', () => {
  const own = { lane: 'ats_feed', boardCompanyId: 'c1', companyId: 'c1', existing: null };
  it("never counts as the company's own site, but an employer tier is kept", () => {
    expect(authorityTier({ ...own, boardConfirmed: true })).toBe('company_site');
    expect(authorityTier({ ...own, boardConfirmed: false })).toBe('job_board');
    expect(authorityTier({ ...own, boardConfirmed: false, existing: 'employer_posted' })).toBe(
      'employer_posted',
    );
  });
});
