import type { Dialect } from '../../controls.js';
import { questionNumber } from '../../ids.js';
import type { FieldDef } from '../../model.js';

const STANDARD = new Set([
  'first_name',
  'last_name',
  'email',
  'phone',
  'resume',
  'cover_letter',
  'location',
]);
const EEOC_NAMES: Record<string, string> = {
  eeo_gender: 'job_application[gender]',
  eeo_race: 'job_application[race]',
  eeo_veteran: 'job_application[veteran_status]',
  eeo_disability: 'job_application[disability_status]',
};

export function greenhouseName(f: FieldDef): string {
  if (STANDARD.has(f.key)) return f.key;
  const eeoc = EEOC_NAMES[f.key];
  if (eeoc) return eeoc;
  if (f.section === 'demographic')
    return `demographic_question_${questionNumber('greenhouse', f.key)}`;
  if (f.section === 'consent')
    return f.key === 'gdpr_processing'
      ? 'gdpr_processing_consent_given'
      : 'gdpr_retention_consent_given';
  return `question_${questionNumber('greenhouse', f.key)}`;
}

export const greenhouseDialect: Dialect = {
  nameOf: greenhouseName,
  idOf: (f) =>
    greenhouseName(f)
      .replace(/[[\]]+/g, '_')
      .replace(/_$/, ''),
  wrapperClass: 'field',
  labelClass: 'label',
  errorClass: 'helper-text helper-text--error',
};
