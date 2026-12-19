import { describe, expect, it } from 'vitest';
import { companyCooldown, companyKeyFrom, type RecentApplication } from './cooldown.js';

const day = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 86_400_000);
const app = (over: Partial<RecentApplication>): RecentApplication => ({
  id: 'a1',
  companyKey: 'id:c1',
  state: 'submitted',
  createdAt: day(0),
  submittedAt: day(0),
  ...over,
});

describe('companyCooldown', () => {
  it('same company within 7 days is blocked; day 7 is allowed', () => {
    expect(companyCooldown([app({})], 'id:c1', day(6.9)).allowed).toBe(false);
    expect(companyCooldown([app({})], 'id:c1', day(7)).allowed).toBe(true);
  });
  it('reports when the block ends and what blocks it', () => {
    const r = companyCooldown([app({})], 'id:c1', day(1));
    expect(r).toEqual({ allowed: false, until: day(7), blockingApplicationId: 'a1' });
  });
  it('a different company is not blocked', () => {
    expect(companyCooldown([app({})], 'id:c2', day(1)).allowed).toBe(true);
  });
  it('in-flight states count', () => {
    for (const state of ['queued', 'drafting', 'awaiting_review', 'needs_you', 'submitting']) {
      expect(companyCooldown([app({ state, submittedAt: null })], 'id:c1', day(1)).allowed).toBe(
        false,
      );
    }
  });
  it('skipped, discovered, matched and never-submitted withdrawn or failed_final do not count', () => {
    for (const state of ['discovered', 'matched', 'skipped']) {
      expect(companyCooldown([app({ state, submittedAt: null })], 'id:c1', day(1)).allowed).toBe(
        true,
      );
    }
    for (const state of ['withdrawn', 'failed_final']) {
      expect(companyCooldown([app({ state, submittedAt: null })], 'id:c1', day(1)).allowed).toBe(
        true,
      );
      expect(companyCooldown([app({ state })], 'id:c1', day(1)).allowed).toBe(false);
    }
  });
  it('company key falls back to a normalized name when unresolved', () => {
    expect(companyKeyFrom('x', 'Acme')).toBe('id:x');
    expect(companyKeyFrom(null, ' ACME, Inc. ')).toBe(companyKeyFrom(null, 'acme inc'));
  });
});
