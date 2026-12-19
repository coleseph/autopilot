import { describe, expect, it } from 'vitest';
import { fieldSignature, normalizeLabel, optionsDigest } from './signature.js';

describe('field signatures', () => {
  it('normalizes labels: case, punctuation, required markers', () => {
    expect(normalizeLabel('Why do you want to work here? *')).toBe('why do you want to work here');
    expect(normalizeLabel('  First   Name (required)')).toBe('first name');
    expect(normalizeLabel('Café')).toBe('cafe');
  });

  it('is the same for the same field from either source and order of options', () => {
    const a = fieldSignature({
      ats: 'greenhouse',
      family: 'single',
      label: 'Remote?',
      options: ['Yes', 'No'],
    });
    const b = fieldSignature({
      ats: 'greenhouse',
      family: 'single',
      label: 'remote',
      options: ['no', 'YES'],
    });
    expect(a).toBe(b);
  });

  it('differs by ATS, family and options', () => {
    const base = {
      ats: 'greenhouse' as const,
      family: 'single' as const,
      label: 'Remote',
      options: ['Yes', 'No'],
    };
    const sig = fieldSignature(base);
    expect(fieldSignature({ ...base, ats: 'lever' })).not.toBe(sig);
    expect(fieldSignature({ ...base, family: 'multi' })).not.toBe(sig);
    expect(fieldSignature({ ...base, options: ['Yes', 'No', 'Maybe'] })).not.toBe(sig);
  });

  it('keys vendor-fixed fields by name, ignoring the label', () => {
    const a = fieldSignature({
      ats: 'greenhouse',
      family: 'single',
      systemName: 'job_application[gender]',
      label: 'Gender',
      options: [],
    });
    const b = fieldSignature({
      ats: 'greenhouse',
      family: 'single',
      systemName: 'job_application[gender]',
      label: 'Sex',
      options: [],
    });
    expect(a).toBe(b);
    expect(a).toContain('@job_application[gender]');
  });

  it('ignores options for non-choice families', () => {
    expect(optionsDigest('text', ['a'])).toBe('-');
    expect(optionsDigest('single', [])).toBe('-');
  });
});
