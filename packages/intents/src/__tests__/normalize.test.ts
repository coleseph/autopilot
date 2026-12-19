import { describe, expect, it } from 'vitest';
import { normalizeQuestion } from '../normalize.js';

describe('normalizeQuestion', () => {
  it.each([
    ['First Name*', 'first name'],
    ['  Résumé / CV (required) ', 'resume cv'],
    ["What's your notice period?", 'whats your notice period'],
    ['EMAIL ADDRESS (Optional)', 'email address'],
    ['Gender\u00a0identity', 'gender identity'],
    ['', ''],
  ])('%j -> %j', (input, out) => {
    expect(normalizeQuestion(input)).toBe(out);
  });

  it('replaces the company name, also when it has punctuation', () => {
    expect(normalizeQuestion('Why Acme, Inc.?', { companyName: 'Acme, Inc.' })).toBe(
      'why the company',
    );
    expect(normalizeQuestion('Have you worked at Hooli before?', { companyName: 'Hooli' })).toBe(
      'have you worked at the company before',
    );
  });

  it('caps input length', () => {
    expect(normalizeQuestion('a '.repeat(5_000)).length).toBeLessThanOrEqual(2_000);
  });
});
