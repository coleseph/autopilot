import { describe, expect, it } from 'vitest';
import { isSensitiveWords, looksEnglish, neverFillClass } from './never-fill.js';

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
    ['I have read and understood the above', 'consent'],
    ['By checking this box you allow us to contact you', 'consent'],
    ['May we contact you about other jobs?', 'consent'],
    ["Today's date", 'signature'],
    ['Ich stimme der Verarbeitung meiner Daten zu', 'consent'],
    ['Einwilligung nach DSGVO', 'consent'],
  ])('%s is %s', (label, cls) => {
    expect(neverFillClass({ label })).toBe(cls);
  });

  // W2's review of part 1: forms ask in the second person, or with one bare word.
  it.each([
    ['May we retain your resume for other positions?', 'consent'],
    ['Can we keep your information on file?', 'consent'],
    ['Allow us to store your application for 12 months', 'consent'],
    ['Would you like to join our candidate database?', 'consent'],
    ['Do you give us permission to contact you about other jobs?', 'consent'],
    ['Yes, I would like to receive updates', 'consent'],
    ['Opt-in to communications', 'consent'],
    ['Opt in to our emails', 'consent'],
    ['Do you authorize us to run a background screening?', 'consent'],
    ['By checking this box you confirm the information provided is correct', 'certification'],
    ['Please confirm that everything in this application is accurate', 'certification'],
    ['Please acknowledge the statement above', 'certification'],
    ['Accept', 'consent'],
    ['Agree', 'consent'],
    ['I agree', 'consent'],
    ['Yes, I accept', 'consent'],
  ])('asked of the person, %s is %s', (label, cls) => {
    expect(neverFillClass({ label })).toBe(cls);
  });

  it('a question whose choice is one bare word of agreement is a consent', () => {
    expect(neverFillClass({ label: 'Almost done' }, ['Agree', 'Disagree'])).toBe('consent');
    expect(neverFillClass({ label: 'Almost done', groupLabel: 'Accept' })).toBe('consent');
    expect(neverFillClass({ label: 'Do you need a visa?' }, ['Yes', 'No'])).toBeNull();
  });

  it.each([
    'Years of experience',
    'Will you now or in the future require sponsorship?',
    'Desired salary',
    'Are you willing to relocate?',
    'Earliest start date',
    'Which office do you prefer?',
    'Do you agree with remote work as a default?',
    'How did you hear about us?',
  ])('the wider patterns still leave an ordinary question alone: %s', (label) => {
    expect(neverFillClass({ label })).toBeNull();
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

  it('reads the labels of the choices too (Security review of part 1)', () => {
    expect(neverFillClass({ label: 'Almost done' }, ['I agree to the terms', 'No'])).toBe(
      'consent',
    );
    expect(neverFillClass({ label: 'One more thing' }, ['I certify that this is true'])).toBe(
      'certification',
    );
    expect(neverFillClass({ label: 'Are you authorized to work here?' }, ['Yes', 'No'])).toBeNull();
  });
});

describe('sensitive questions are told from their own words (T-754 AC 3)', () => {
  it.each([
    'Do you have a disability?',
    'Date of birth',
    'Birthdate',
    'Gender',
    'What are your pronouns?',
    'Race / Ethnicity',
    'Are you Hispanic or Latino?',
    'Veteran status',
    'Have you ever been convicted of a crime?',
    'Do you have a criminal record?',
    'Voluntary self-identification',
    'Sexual orientation',
    'Do you need any accommodations?',
  ])('%s', (label) => {
    expect(isSensitiveWords({ label })).toBe(true);
  });

  it('reads the group label, the choices, the name and the id', () => {
    expect(isSensitiveWords({ label: 'Yes', groupLabel: 'Disability status' })).toBe(true);
    expect(isSensitiveWords({ label: 'Please choose' }, ['Male', 'Female', 'Non-binary'])).toBe(
      true,
    );
    expect(isSensitiveWords({ label: 'Choose one', name: 'eeo_gender' })).toBe(true);
    expect(isSensitiveWords({ label: 'Date', id: 'dob' })).toBe(true);
  });

  it.each([
    'First name',
    'Are you legally authorized to work in the United States?',
    'Why do you want this job?',
    'Years of experience with SQL',
    'Expected salary',
    'When can you start?',
  ])('an ordinary question is not sensitive: %s', (label) => {
    expect(isSensitiveWords({ label })).toBe(false);
  });
});

describe('a label must read as English to be screened (T-754 AC 3)', () => {
  it.each(['Why do you want this job?', 'When can you start?', 'What is your notice period?'])(
    'English: %s',
    (label) => {
      expect(looksEnglish(label)).toBe(true);
    },
  );

  it.each([
    'Sind Sie mit der Speicherung einverstanden?',
    'Pouvez-vous commencer dans un mois ?',
    '\u00bfPuede empezar en un mes?',
    'Gehaltsvorstellung',
    'Wann k\u00f6nnen Sie anfangen?',
    '\u3044\u3064\u304b\u3089\u52e4\u52d9\u3067\u304d\u307e\u3059\u304b',
    'Salary',
    '',
  ])('not English, or too short to tell: %s', (label) => {
    expect(looksEnglish(label)).toBe(false);
  });
});
