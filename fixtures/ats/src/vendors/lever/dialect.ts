import type { Dialect } from '../../controls.js';
import { fieldUuid } from '../../ids.js';
import type { FieldDef } from '../../model.js';

const STANDARD: Record<string, string> = {
  full_name: 'name',
  email: 'email',
  phone: 'phone',
  current_company: 'org',
  location: 'location',
  linkedin: 'urls[LinkedIn]',
  github: 'urls[GitHub]',
  website: 'urls[Portfolio]',
  resume: 'resume',
  eeo_gender: 'eeo[gender]',
  eeo_race: 'eeo[race]',
  eeo_veteran: 'eeo[veteran]',
  eeo_disability: 'eeo[disability]',
  demo_orientation: 'eeo[orientation]',
  demo_pronouns: 'eeo[pronouns]',
  gdpr_processing: 'consent[store]',
  gdpr_retention: 'consent[marketing]',
};

export function leverName(f: FieldDef): string {
  return STANDARD[f.key] ?? `cards[${fieldUuid(f.key)}][field0]`;
}

export const leverDialect: Dialect = {
  nameOf: leverName,
  idOf: (f) => (f.key === 'resume' ? 'resume-upload-input' : `lever-${f.key}`),
  wrapperClass: 'application-question',
  labelClass: 'application-label',
  errorClass: 'application-error',
};
