/**
 * Ashby names. Only the system fields have stable names (`_systemfield_*`); every other field is
 * named by a form-specific UUID, so it is identified by its label. That matters for S3: an EEO or
 * demographic question cannot be tied to an exact intent by name here, so it is classified S3 by
 * its label (to keep it away from every non-exact answer) and never filled by the plan.
 */
import { normalizeLabel, type FieldSection } from '@autopilot/ats-core';

export const SYSTEM_FIELDS: Readonly<Record<string, { section: FieldSection; intent: string }>> = {
  _systemfield_name: { section: 'standard', intent: 'legal_name' },
  _systemfield_email: { section: 'standard', intent: 'email' },
  _systemfield_resume: { section: 'standard', intent: 'resume' },
  _systemfield_location: { section: 'standard', intent: 'current_location' },
};

export function systemField(name: string) {
  return Object.hasOwn(SYSTEM_FIELDS, name) ? SYSTEM_FIELDS[name] : undefined;
}

const EEOC_WORDS = ['gender', 'race', 'ethnicity', 'hispanic', 'veteran', 'disability'];
const DEMOGRAPHIC_PHRASES = [
  'sexual orientation',
  'pronoun',
  'transgender',
  'gender identity',
  'religion',
  'marital status',
];
const CONSENT_PHRASES = ['consent', 'personal data', 'privacy', 'gdpr'];

/** Section of a field by what it asks. Anything sensitive is S3 (see sectionSensitivity). */
export function sectionOfLabel(label: string, isBoolean: boolean): FieldSection {
  const n = normalizeLabel(label);
  if (DEMOGRAPHIC_PHRASES.some((p) => n.includes(p))) return 'demographic';
  if (EEOC_WORDS.some((w) => n === w || n.startsWith(`${w} `) || n.endsWith(` ${w}`)))
    return 'eeoc';
  if (n.includes('equal employment') || n.includes('protected veteran')) return 'eeoc';
  if (isBoolean && CONSENT_PHRASES.some((p) => n.includes(p))) return 'consent';
  return 'custom';
}
