import { describe, expect, it } from 'vitest';
import {
  HIRING_SYSTEMS,
  HiringSystemSchema,
  TERMS_HOSTS,
  TERMS_REASON_CODES,
  TERMS_REASON_TEXT,
  TermsEntrySchema,
  TermsResolveInputSchema,
  isBannedTermsHost,
} from './submission-terms';

const ENTRY = {
  system: 'lever',
  verdict: 'auto_allowed',
  reason: 'terms_allow',
  termsUrl: 'https://www.lever.co/legal/terms-of-service',
  readOn: '2026-12-25',
  readBy: 'session',
  rereadBy: '2027-06-23',
};

describe('T-953 AC 4: LinkedIn, Indeed and Glassdoor can not be added', () => {
  const BANNED = ['linkedin', 'indeed', 'glassdoor'];

  it('T-953 AC 4: none is a hiring system, however it is written', () => {
    for (const name of BANNED) {
      for (const v of [name, name.toUpperCase(), `${name}.com`, ` ${name}`]) {
        expect(HiringSystemSchema.safeParse(v).success, v).toBe(false);
        expect(TermsEntrySchema.safeParse({ ...ENTRY, system: v }).success, v).toBe(false);
        expect(
          TermsResolveInputSchema.safeParse({
            system: v,
            employer: null,
            candidateLogin: false,
            today: '2026-12-26',
            register: { version: 'terms-v1', entries: [] },
            confirmations: [],
          }).success,
          v,
        ).toBe(false);
      }
    }
  });

  it('T-953 AC 4: none can be the terms URL of any system, on any host form', () => {
    const urls = [
      'https://www.linkedin.com/legal/user-agreement',
      'https://linkedin.com/legal',
      'https://uk.indeed.com/legal',
      'https://www.glassdoor.com/about/terms/',
      'https://www.glassdoor.co.uk/about/terms/',
      'https://www.glassdoor.de/terms',
      'https://my.greenhouse.io@linkedin.com/terms',
      'https://linkedin.com:443/terms',
    ];
    for (const system of HIRING_SYSTEMS) {
      for (const termsUrl of urls) {
        expect(TermsEntrySchema.safeParse({ ...ENTRY, system, termsUrl }).success, termsUrl).toBe(
          false,
        );
      }
    }
  });

  it('T-953 AC 4: the host check names them, and no system lists their domains', () => {
    for (const h of ['linkedin.com', 'www.indeed.com', 'glassdoor.co.in', 'a.b.glassdoor.fr']) {
      expect(isBannedTermsHost(h), h).toBe(true);
    }
    expect(isBannedTermsHost('lever.co')).toBe(false);
    expect(JSON.stringify(TERMS_HOSTS)).not.toMatch(/linkedin|indeed|glassdoor/u);
  });
});

describe('T-953: the entry shape', () => {
  it('accepts a good entry, and defaults conditions to none', () => {
    const parsed = TermsEntrySchema.parse(ENTRY);
    expect(parsed.conditions).toEqual([]);
  });

  it('keeps the closed list of reasons in step with their sentences', () => {
    expect(TERMS_REASON_CODES.length).toBe(Object.keys(TERMS_REASON_TEXT).length);
  });

  it('refuses a verdict with a reason that belongs to another, and conditions on a one-click entry', () => {
    expect(TermsEntrySchema.safeParse({ ...ENTRY, verdict: 'manual' }).success).toBe(false);
    expect(
      TermsEntrySchema.safeParse({
        ...ENTRY,
        verdict: 'one_click',
        reason: 'terms_need_counsel',
        conditions: ['no_candidate_login'],
      }).success,
    ).toBe(false);
  });

  it('refuses an employer token that is not a board token', () => {
    for (const employer of ['Acme', '-acme', 'a b', '', 'a'.repeat(65)]) {
      expect(TermsEntrySchema.safeParse({ ...ENTRY, employer }).success, employer).toBe(false);
    }
    expect(TermsEntrySchema.safeParse({ ...ENTRY, employer: 'acme-1' }).success).toBe(true);
  });
});
