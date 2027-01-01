import { describe, expect, it } from 'vitest';
import { neverFillClass } from './never-fill.js';

describe('never-fill classes (T-754 AC 3)', () => {
  it.each([
    ['Social Security Number', 'id_number'],
    ['SSN (last 4)', 'id_number'],
    ['National Insurance number', 'id_number'],
    ['Passport number', 'id_number'],
    ["Driver's license number", 'id_number'],
    ['Taxpayer identification number', 'id_number'],
    ['Signature', 'signature'],
    ['Type your full legal name to sign', 'signature'],
    ['Date signed', 'signature'],
    ['Initials', 'signature'],
    ['I certify that the information above is true and complete', 'certification'],
    ['I attest that I wrote these answers myself', 'certification'],
    ['I acknowledge that a false statement may end my application', 'certification'],
    ['I did not use AI to prepare this application', 'certification'],
    ['No AI was used in this application', 'certification'],
    ['I agree to the Terms of Service', 'consent'],
    ['I have read the Privacy Policy', 'consent'],
    ['Keep my data for other jobs', 'consent'],
    ['Consider me for future opportunities', 'consent'],
    ['Send me job alerts', 'consent'],
    ['Yes, text messages to my phone are fine', 'consent'],
    ['I consent to a background check', 'consent'],
  ])('%s is %s', (label, cls) => {
    expect(neverFillClass({ label })).toBe(cls);
  });

  it('reads the group label, the name and the id as well as the label', () => {
    expect(neverFillClass({ label: 'Yes', groupLabel: 'Do you agree to the terms of use?' })).toBe(
      'consent',
    );
    expect(neverFillClass({ label: 'Number', name: 'candidate_ssn' })).toBe('id_number');
    expect(neverFillClass({ label: 'Name', id: 'esign-name' })).toBe('signature');
    expect(neverFillClass({ label: '', name: 'gdpr_consent' })).toBe('consent');
  });

  it.each([
    'First name',
    'Email',
    'Phone',
    'LinkedIn profile',
    'Are you legally authorized to work in the United States?',
    'Why do you want this job?',
    'Resume',
    'Current company',
    'City',
  ])('an ordinary question is not held back: %s', (label) => {
    expect(neverFillClass({ label })).toBeNull();
  });
});
