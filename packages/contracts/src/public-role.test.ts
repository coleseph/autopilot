/** T-964 AC 1 (contracts layer): a crawled page cannot carry a description. */
import { describe, expect, it } from 'vitest';
import { PublicRolePage } from './public-role';

const facts = {
  roleId: '0190f000-0000-7000-8000-000000000001',
  title: 'Backend Engineer',
  company: { id: null, name: 'Acme' },
  places: ['Austin, Texas'],
  remoteType: 'hybrid',
  remoteCountries: [],
  pay: null,
  seniority: 'senior',
  sponsorship: 'unknown',
  firstListedAt: '2026-12-12T10:00:00.000Z',
  lastSeenAt: null,
  skills: ['PostgreSQL'],
  summary: 'Acme is hiring: Backend Engineer.',
  postings: [
    {
      tier: 'company_site',
      sourceName: 'acme.example',
      url: 'https://acme.example/jobs/1',
      lastSeenAt: null,
    },
  ],
};

describe('PublicRolePage (T-964 D1, AC 1)', () => {
  it.each(['company_site', 'job_board'] as const)(
    'T-964 AC 1: a %s page has no description key',
    (tier) => {
      expect(PublicRolePage.safeParse({ tier, ...facts }).success).toBe(true);
      expect(PublicRolePage.safeParse({ tier, ...facts, description: 'the text' }).success).toBe(
        false,
      );
    },
  );

  it.each(['employer_posted', 'employer_claimed'] as const)(
    'T-964 AC 1: a %s page carries its description, and needs it',
    (tier) => {
      expect(PublicRolePage.safeParse({ tier, ...facts, description: 'the text' }).success).toBe(
        true,
      );
      expect(PublicRolePage.safeParse({ tier, ...facts }).success).toBe(false);
    },
  );

  it('refuses a posting link that is not https', () => {
    const bad = { ...facts, postings: [{ ...facts.postings[0], url: 'http://acme.example/1' }] };
    expect(PublicRolePage.safeParse({ tier: 'job_board', ...bad }).success).toBe(false);
    const js = { ...facts, postings: [{ ...facts.postings[0], url: 'javascript:alert(1)' }] };
    expect(PublicRolePage.safeParse({ tier: 'job_board', ...js }).success).toBe(false);
  });
});
