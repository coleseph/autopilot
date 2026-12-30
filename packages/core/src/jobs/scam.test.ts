/**
 * Scam score (CO-16 part 2). Precision on the labelled table is the gate: a legitimate posting that
 * is flagged would be hidden from every user, so no legitimate fixture may reach the threshold.
 */
import { describe, expect, it } from 'vitest';
import {
  SCAM_SIGNALS,
  SCAM_THRESHOLD,
  SCAM_WEIGHTS,
  scamScore,
  type ScamInput,
  type ScamSignal,
} from './scam.js';
import { LEGIT, SCAMS } from './scam.fixtures.js';

const base: ScamInput = {
  title: 'Engineer',
  description: 'Build things.',
  applyUrl: 'https://boards.greenhouse.io/a/1',
  companyDomain: null,
  boardAts: 'greenhouse',
  seniority: null,
  compMin: null,
  compMax: null,
  compPeriod: null,
  compCurrency: null,
};
const signalsOf = (o: Partial<ScamInput>): readonly ScamSignal[] =>
  scamScore({ ...base, ...o }).signals;

describe('scam score on the labelled table', () => {
  it('flags no legitimate posting (precision 1.0)', () => {
    const wrong = LEGIT.filter((l) => scamScore(l.input).flagged).map(
      (l) => `${l.name}: ${scamScore(l.input).signals.join(',')}`,
    );
    expect(wrong).toEqual([]);
  });

  it('flags at least 90% of the scam postings', () => {
    const missed = SCAMS.filter((s) => !scamScore(s.input).flagged).map((s) => s.name);
    expect(SCAMS.length - missed.length, `missed: ${missed.join('; ')}`).toBeGreaterThanOrEqual(
      Math.ceil(SCAMS.length * 0.9),
    );
  });

  it('has a table large enough to mean something', () => {
    expect(SCAMS.length).toBeGreaterThanOrEqual(20);
    expect(LEGIT.length).toBeGreaterThanOrEqual(35);
  });
});

describe('signals', () => {
  it('a payment request flags on its own', () => {
    const r = scamScore({ ...base, description: 'Pay a small fee to secure your spot.' });
    expect(r.signals).toEqual(['payment_request']);
    expect(r.flagged).toBe(true);
  });

  it('no other signal flags on its own', () => {
    const alone: Partial<ScamInput>[] = [
      { description: 'Message our recruiter on Telegram to apply.' },
      { description: 'Write to jobs@gmail.com' },
      { applyUrl: 'https://evil.example/apply' },
      {
        title: 'Junior Dev',
        seniority: 'junior',
        compMax: 900_000,
        compPeriod: 'year',
        compCurrency: 'USD',
      },
    ];
    for (const a of alone) {
      const r = scamScore({ ...base, ...a });
      expect(r.signals.length, JSON.stringify(a)).toBe(1);
      expect(r.flagged).toBe(false);
    }
  });

  it('two weaker signals flag together', () => {
    const r = scamScore({
      ...base,
      description: 'Message our recruiter on Telegram. Email jobs@gmail.com',
    });
    expect(r.signals).toEqual(['off_platform_contact', 'free_mail_contact']);
    expect(r.flagged).toBe(true);
  });

  it('a denied payment sentence is not a request, but a later real one still is', () => {
    expect(signalsOf({ description: 'We never charge a registration fee.' })).toEqual([]);
    expect(
      signalsOf({ description: 'We never charge a registration fee. Pay a fee to start.' }),
    ).toEqual(['payment_request']);
  });

  it('judges the apply host by labels, not by substring', () => {
    expect(signalsOf({ applyUrl: 'https://job-boards.greenhouse.io/a/1' })).toEqual([]);
    expect(signalsOf({ applyUrl: 'https://evilgreenhouse.io/a/1' })).toEqual([
      'apply_host_mismatch',
    ]);
    expect(signalsOf({ applyUrl: 'https://greenhouse.io.evil.example/a' })).toEqual([
      'apply_host_mismatch',
    ]);
    expect(
      signalsOf({ applyUrl: 'https://careers.acme.example/1', companyDomain: 'acme.example' }),
    ).toEqual([]);
  });

  it('T-852: compares the yearly figure whatever the posting quoted, in dollars only', () => {
    const junior = { title: 'Junior Dev', seniority: 'junior', compCurrency: 'USD' } as const;
    expect(signalsOf({ ...junior, compMax: 249_600, compPeriod: 'hour' })).toEqual([
      'pay_above_band',
    ]);
    expect(signalsOf({ ...junior, compMax: 180_000, compPeriod: 'month' })).toEqual([]);
    expect(
      signalsOf({ ...junior, compMax: 999_999, compPeriod: 'year', compCurrency: 'EUR' }),
    ).toEqual([]);
  });

  it('weights make the threshold reachable only as documented', () => {
    const w = SCAM_WEIGHTS;
    expect(w.payment_request).toBeGreaterThanOrEqual(SCAM_THRESHOLD);
    for (const s of SCAM_SIGNALS)
      if (s !== 'payment_request') expect(w[s]).toBeLessThan(SCAM_THRESHOLD);
  });

  it('returns codes only, never posting text', () => {
    const r = scamScore({
      ...base,
      description: 'Pay a fee. secret-token-123 on telegram contact',
    });
    expect(JSON.stringify(r)).not.toContain('secret-token');
  });
});

describe('hostile input', () => {
  it('finishes quickly on very long and degenerate text', () => {
    const inputs = [
      ' '.repeat(200_000),
      'a@'.repeat(100_000),
      `${'.'.repeat(100_000)}fee`,
      'telegram '.repeat(30_000),
      `${'x'.repeat(100_000)}@gmail.com`,
    ];
    for (const description of inputs) {
      const t0 = performance.now();
      scamScore({ ...base, description, applyUrl: `https://${'a.'.repeat(50_000)}com/` });
      expect(performance.now() - t0).toBeLessThan(500);
    }
  });
});
