/**
 * Lever input names that are fixed across every posting, and the intents they carry. A field with
 * one of these names is keyed by its name in the signature and mapped to its intent exactly, which
 * is what lets S3 (EEO) fields be filled at all (TM-TLR-03). Custom questions are
 * `cards[<uuid>][field<n>]` and map by label only.
 */
import type { FieldSection } from '@autopilot/ats-core';

export const SYSTEM_FIELDS: Readonly<Record<string, { section: FieldSection; intent?: string }>> = {
  name: { section: 'standard', intent: 'full_name' },
  email: { section: 'standard', intent: 'email' },
  phone: { section: 'standard', intent: 'phone' },
  org: { section: 'standard', intent: 'current_employer' },
  location: { section: 'standard', intent: 'current_location' },
  'urls[LinkedIn]': { section: 'standard', intent: 'linkedin_url' },
  'urls[GitHub]': { section: 'standard', intent: 'github_url' },
  'urls[Portfolio]': { section: 'standard', intent: 'portfolio_url' },
  resume: { section: 'standard', intent: 'resume' },
  'eeo[gender]': { section: 'eeoc', intent: 'eeo_gender' },
  'eeo[race]': { section: 'eeoc', intent: 'eeo_race' },
  'eeo[veteran]': { section: 'eeoc', intent: 'veteran_status' },
  'eeo[disability]': { section: 'eeoc', intent: 'disability_status' },
  // Voluntary survey questions differ per company: label-keyed, never an exact intent.
  'eeo[orientation]': { section: 'demographic' },
  'eeo[pronouns]': { section: 'demographic' },
  'consent[store]': { section: 'consent', intent: 'privacy_consent' },
  'consent[marketing]': { section: 'consent', intent: 'future_opportunities_consent' },
};

export function systemField(name: string) {
  return Object.hasOwn(SYSTEM_FIELDS, name) ? SYSTEM_FIELDS[name] : undefined;
}

/** Section of a field that is not a system field. */
export function sectionOfName(name: string): FieldSection {
  if (name.startsWith('eeo[')) return 'demographic';
  if (name.startsWith('consent[')) return 'consent';
  return 'custom';
}
