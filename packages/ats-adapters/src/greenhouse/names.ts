/**
 * Greenhouse field names that are fixed across every job board, and the intents they carry.
 * A field with one of these names is keyed by its name in the signature and mapped to its
 * intent exactly, which is what lets S3 (EEO) fields be filled at all (TM-TLR-03).
 */
import type { FieldSection } from '@autopilot/ats-core';

export const SYSTEM_FIELDS: Readonly<Record<string, { section: FieldSection; intent?: string }>> = {
  first_name: { section: 'standard', intent: 'first_name' },
  last_name: { section: 'standard', intent: 'last_name' },
  email: { section: 'standard', intent: 'email' },
  phone: { section: 'standard', intent: 'phone' },
  resume: { section: 'standard', intent: 'resume' },
  cover_letter: { section: 'standard' },
  location: { section: 'standard', intent: 'current_location' },
  'job_application[gender]': { section: 'eeoc', intent: 'eeo_gender' },
  'job_application[race]': { section: 'eeoc', intent: 'eeo_race' },
  'job_application[hispanic_ethnicity]': { section: 'eeoc', intent: 'eeo_hispanic_latino' },
  'job_application[veteran_status]': { section: 'eeoc', intent: 'veteran_status' },
  'job_application[disability_status]': { section: 'eeoc', intent: 'disability_status' },
  gdpr_processing_consent_given: { section: 'consent', intent: 'privacy_consent' },
  gdpr_retention_consent_given: { section: 'consent', intent: 'future_opportunities_consent' },
};

export function systemField(name: string) {
  return Object.hasOwn(SYSTEM_FIELDS, name) ? SYSTEM_FIELDS[name] : undefined;
}

/** Section of a field that is not a system field. */
export function sectionOfName(name: string): FieldSection {
  if (name.startsWith('job_application[')) return 'eeoc';
  if (name.startsWith('demographic_')) return 'demographic';
  if (name.startsWith('gdpr_')) return 'consent';
  return 'custom';
}
