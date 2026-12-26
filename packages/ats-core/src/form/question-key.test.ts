import { describe, expect, it } from 'vitest';
import { fieldSignature, questionKey } from './signature.js';

const q = (
  label: string,
  family: 'text' | 'single' | 'long_text' = 'text',
  options: string[] = [],
) => questionKey({ family, label, options });

describe('T-956 AC 4: question key', () => {
  it('is the same question on Greenhouse and on Lever', () => {
    const base = {
      family: 'single',
      label: 'Are you willing to relocate? *',
      options: ['Yes', 'No'],
    } as const;
    expect(questionKey({ ...base, ats: 'greenhouse' })).toBe(
      questionKey({ ...base, ats: 'lever' }),
    );
    expect(fieldSignature({ ...base, ats: 'greenhouse' })).not.toBe(
      fieldSignature({ ...base, ats: 'lever' }),
    );
  });

  it('keeps the country: authorized to work in the US and in Canada differ', () => {
    expect(q('Are you authorized to work in the US?')).not.toBe(
      q('Are you authorized to work in Canada?'),
    );
  });

  it('keeps every answer-changing word: state, number and year', () => {
    expect(q('Do you live in California?')).not.toBe(q('Do you live in Texas?'));
    expect(q('Do you have 5 years of Python?')).not.toBe(q('Do you have 3 years of Python?'));
    expect(q('Can you start before 2027?')).not.toBe(q('Can you start before 2028?'));
  });

  it('keeps a word at the end of a label longer than the signature keeps', () => {
    const lead = 'Please read the following statement carefully before answering. '.repeat(5);
    expect(lead.length).toBeGreaterThan(300);
    const us = q(`${lead} Are you authorized to work in the US?`);
    const ca = q(`${lead} Are you authorized to work in Canada?`);
    expect(us).not.toBe(ca);
    // The signature cuts the label at 160 characters, so it cannot tell these two apart.
    const sig = (l: string) =>
      fieldSignature({ ats: 'lever', family: 'text', label: l, options: [] });
    expect(sig(`${lead} US?`)).toBe(sig(`${lead} Canada?`));
    expect(us.length).toBeLessThan(260);
  });

  it('puts the options in the key: one different option is a different question', () => {
    const a = q('Which office?', 'single', ['New York', 'Remote']);
    expect(q('Which office?', 'single', ['Remote', 'New York'])).toBe(a);
    expect(q('Which office?', 'single', ['New York', 'Remote', 'London'])).not.toBe(a);
    expect(q('Which office?', 'single', ['New York', 'Toronto'])).not.toBe(a);
    const long = 'x'.repeat(170);
    expect(q('Pick one', 'single', [`${long} a`, 'b'])).not.toBe(
      q('Pick one', 'single', [`${long} c`, 'b']),
    );
  });

  it('puts the control family in the key', () => {
    expect(q('Cover letter', 'text')).not.toBe(q('Cover letter', 'long_text'));
  });

  it('ignores case, punctuation and the required marker', () => {
    expect(q('Willing to relocate? *')).toBe(q('willing to relocate (required)'));
  });

  it('keeps a vendor-fixed name to its vendor', () => {
    const f = { family: 'text', label: 'x', options: [], systemName: 'question_1' } as const;
    expect(questionKey({ ...f, ats: 'greenhouse' })).not.toBe(questionKey({ ...f, ats: 'lever' }));
  });
});
