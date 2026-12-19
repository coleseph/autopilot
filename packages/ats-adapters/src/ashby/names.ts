/**
 * Ashby system fields: names fixed across every job board (`_systemfield_*`), keyed by name in
 * the signature and mapped to their intent exactly. Every other Ashby field is named by a per-form
 * UUID, so it is keyed by label and never exact.
 *
 * Ashby renders its EEO and demographic questions as UUID-named fields, so their section is
 * inferred from the label. The lexicon over-matches on purpose: a false hit only sends a field to
 * needs-you as S3 (never filled by a fuzzy match), while a miss would treat an S3 question as S1.
 */
import type { FieldSection } from '@autopilot/ats-core';

export const ASHBY_SYSTEM_FIELDS: Readonly<
  Record<string, { section: FieldSection; intent?: string }>
> = {
  _systemfield_name: { section: 'standard', intent: 'legal_name' },
  _systemfield_email: { section: 'standard', intent: 'email' },
  _systemfield_resume: { section: 'standard', intent: 'resume' },
  _systemfield_location: { section: 'standard', intent: 'current_location' },
};

export function ashbySystemField(name: string) {
  return Object.hasOwn(ASHBY_SYSTEM_FIELDS, name) ? ASHBY_SYSTEM_FIELDS[name] : undefined;
}

const S3_WORDS = [
  'gender',
  'sex',
  'race',
  'racial',
  'ethnicity',
  'ethnic',
  'hispanic',
  'latino',
  'latina',
  'latinx',
  'veteran',
  'disability',
  'disabled',
  'sexual orientation',
  'orientation',
  'lgbtq',
  'national origin',
  'religion',
  'religious',
  'marital',
  'military',
  'armed forces',
  'transgender',
  'pronoun',
  'pronouns',
  'date of birth',
  'birth date',
  'age',
  'criminal',
  'conviction',
  'arrest',
  'felony',
  'social security',
  'ssn',
];

/**
 * Section of a UUID-named Ashby field, from its label (normalized, see normalizeLabel). S3 words
 * win over consent, so "I consent to share my gender" is still S3.
 */
export function ashbySectionOf(normalizedLabel: string): FieldSection {
  const words = ` ${normalizedLabel} `;
  if (S3_WORDS.some((w) => words.includes(` ${w} `))) return 'demographic';
  if (words.includes(' consent ')) return 'consent';
  return 'custom';
}
