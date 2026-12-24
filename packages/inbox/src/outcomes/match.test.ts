import { describe, expect, it } from 'vitest';
import type { EmailClassification } from '../classifier/classify.js';
import {
  displayNameOf,
  matchOutcome,
  namesCompany,
  vendorOf,
  type OutcomeCandidateInput,
} from './match.js';

const cls = (over: Partial<EmailClassification> = {}): EmailClassification => ({
  category: 'auto_ack',
  confidence: 0.95,
  method: 'rule',
  ruleId: 'auto_ack',
  action: 'label_archive',
  senderDomain: 'us.greenhouse-mail.io',
  authenticated: true,
  trustedAts: true,
  signals: [],
  ...over,
});
const acme: OutcomeCandidateInput = {
  applicationId: 'app-acme',
  ats: 'greenhouse',
  company: 'acme',
};
const globex: OutcomeCandidateInput = {
  applicationId: 'app-globex',
  ats: 'greenhouse',
  company: 'globex',
};
const headers = { fromName: 'Acme Hiring Team', subject: 'Thank you for applying to Acme' };

describe('T-728 email outcomes: matchOutcome', () => {
  it('moves the one matching application, with the event its category maps to', () => {
    expect(matchOutcome(cls(), headers, [acme, globex])).toEqual({
      kind: 'transition',
      applicationId: 'app-acme',
      event: 'acknowledge',
    });
    for (const [category, event] of [
      ['assessment_action', 'assessment_received'],
      ['interview_scheduling', 'interview_requested'],
      ['rejection', 'rejected'],
    ] as const)
      expect(matchOutcome(cls({ category }), headers, [acme])).toMatchObject({ event });
  });

  it('never moves on recruiter outreach, a verification code or other mail', () => {
    for (const category of ['recruiter_outreach', 'verification_code', 'other'] as const)
      expect(matchOutcome(cls({ category }), headers, [acme])).toMatchObject({
        kind: 'none',
        why: 'not_an_outcome',
      });
  });

  it('refuses lookalike sender domains', () => {
    for (const senderDomain of [
      'greenhouse.io.evil.example',
      'greenhouse-io.com',
      'lever.co.attacker.net',
    ])
      expect(
        matchOutcome(
          cls({ senderDomain, trustedAts: false, signals: ['ats_lookalike'] }),
          headers,
          [acme],
        ),
      ).toMatchObject({ kind: 'none', why: 'untrusted_sender' });
    // Even if a lookalike were somehow marked trusted, the vendor table has no entry for it.
    expect(
      matchOutcome(cls({ senderDomain: 'greenhouse.io.evil.example' }), headers, [acme]),
    ).toMatchObject({ why: 'unsupported_vendor' });
  });

  it('refuses unauthenticated mail from a real ATS domain', () => {
    expect(
      matchOutcome(cls({ authenticated: false, signals: ['ats_unauthenticated'] }), headers, [
        acme,
      ]),
    ).toMatchObject({ kind: 'none', why: 'untrusted_sender' });
  });

  it('needs the archive threshold: 0.89 never moves, 0.9 does', () => {
    expect(matchOutcome(cls({ confidence: 0.89 }), headers, [acme])).toMatchObject({
      why: 'low_confidence',
    });
    expect(matchOutcome(cls({ confidence: 0.9 }), headers, [acme]).kind).toBe('transition');
    expect(matchOutcome(cls({ method: 'none' }), headers, [acme])).toMatchObject({
      why: 'low_confidence',
    });
  });

  it('changes nothing with two submitted applications at one company', () => {
    const second = { ...acme, applicationId: 'app-acme-2' };
    expect(matchOutcome(cls(), headers, [acme, second])).toEqual({
      kind: 'none',
      why: 'ambiguous',
      candidates: 2,
    });
  });

  it('refuses a vendor mismatch: Lever mail naming a Greenhouse application company', () => {
    expect(matchOutcome(cls({ senderDomain: 'hire.lever.co' }), headers, [acme])).toMatchObject({
      why: 'no_candidate',
    });
  });

  it('treats another company in the display name, with the target in the subject, as no match', () => {
    expect(
      matchOutcome(
        cls({ category: 'rejection' }),
        { fromName: 'Globex Recruiting', subject: 'Your application to Acme' },
        [acme, globex],
      ),
    ).toMatchObject({ kind: 'none', why: 'company_conflict' });
    // A display name naming a company the user never applied to is no candidate at all.
    expect(
      matchOutcome(
        cls({ category: 'rejection' }),
        { fromName: 'Initech Talent', subject: 'Your application to Acme' },
        [acme],
      ),
    ).toMatchObject({ kind: 'none', why: 'no_candidate' });
  });

  it('is deterministic: the same message gives the same answer (a replay is decided the same)', () => {
    const a = matchOutcome(cls(), headers, [acme, globex]);
    expect(matchOutcome(cls(), headers, [globex, acme])).toEqual(a);
  });
});

describe('T-728 email outcomes: company and vendor helpers', () => {
  it('matches whole tokens only', () => {
    expect(namesCompany('Acmeco Inc', 'acme')).toBe(false);
    expect(namesCompany('Acme, Inc.', 'acme')).toBe(true);
    expect(namesCompany('ACME', 'acme')).toBe(true);
    expect(namesCompany('Café Ñandú Hiring', 'cafe nandu')).toBe(true);
    expect(namesCompany('anything', '')).toBe(false);
  });

  it('reads the display name of a From header, quoted or not, and nothing from a bare address', () => {
    expect(displayNameOf('Acme Hiring <no-reply@greenhouse.io>')).toBe('Acme Hiring');
    expect(displayNameOf('"Acme, Inc." <a@ashbyhq.com>')).toBe('Acme, Inc.');
    expect(displayNameOf('no-reply@greenhouse.io')).toBe('');
    expect(displayNameOf('<no-reply@greenhouse.io>')).toBe('');
  });

  it('maps sender domains to the vendor, subdomains included, lookalikes not', () => {
    expect(vendorOf('us.greenhouse-mail.io')).toBe('greenhouse');
    expect(vendorOf('hire.lever.co')).toBe('lever');
    expect(vendorOf('ashbyhq.com')).toBe('ashby');
    expect(vendorOf('greenhouse.io.evil.example')).toBeNull();
    expect(vendorOf('smartrecruiters.com')).toBeNull();
    expect(vendorOf(null)).toBeNull();
  });
});
