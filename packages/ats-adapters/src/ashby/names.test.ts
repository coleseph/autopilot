import { normalizeLabel } from '@autopilot/ats-core';
import { describe, expect, it } from 'vitest';
import { ashbySectionOf } from './names.js';

const section = (label: string) => ashbySectionOf(normalizeLabel(label));

describe('ashbySectionOf', () => {
  it.each([
    'Gender',
    'What is your gender identity?',
    'Race / Ethnicity',
    'Are you Hispanic or Latino?',
    'Veteran status',
    'Do you have a disability?',
    'Sexual orientation',
    'Date of birth',
    'Have you ever had a criminal conviction?',
    'I consent to share my gender for EEO reporting',
    'What is your national origin?',
    'Religion',
    'Marital status',
    'Have you served in the armed forces?',
    'Have you ever been convicted of a felony?',
  ])('%s is S3 (demographic)', (label) => {
    expect(section(label)).toBe('demographic');
  });

  it.each([
    ['I consent to the processing of my personal data', 'consent'],
    ['Why do you want to work here?', 'custom'],
    ['Agency name', 'custom'],
    ['Message', 'custom'],
    ['Years of experience', 'custom'],
  ])('%s is %s', (label, want) => {
    expect(section(label)).toBe(want);
  });
});
