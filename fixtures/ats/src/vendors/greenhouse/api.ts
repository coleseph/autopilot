import { greenhouseName } from './dialect.js';
import { jobIdFor } from '../../ids.js';
import type { FieldDef, Variant } from '../../model.js';

interface GhValue {
  label: string;
  value: number;
}
interface GhField {
  name: string;
  type:
    | 'input_text'
    | 'input_file'
    | 'textarea'
    | 'multi_value_single_select'
    | 'multi_value_multi_select';
  values: GhValue[];
}
interface GhQuestion {
  description: string | null;
  label: string;
  required: boolean;
  fields: GhField[];
}

function ghType(f: FieldDef): GhField['type'] {
  switch (f.kind) {
    case 'file':
      return 'input_file';
    case 'textarea':
      return 'textarea';
    case 'select':
    case 'radio':
      return 'multi_value_single_select';
    case 'multiselect':
    case 'checkbox':
    case 'consent':
      return 'multi_value_multi_select';
    default:
      return 'input_text';
  }
}

function values(f: FieldDef): GhValue[] {
  if (f.kind === 'checkbox' || f.kind === 'consent') return [{ label: 'Yes', value: 1 }];
  if (f.kind === 'radio' && f.options?.join() === 'Yes,No')
    return [
      { label: 'Yes', value: 1 },
      { label: 'No', value: 0 },
    ];
  return (f.options ?? []).map((label, i) => ({ label, value: i + 1 }));
}

function question(f: FieldDef): GhQuestion {
  const fields: GhField[] = [{ name: greenhouseName(f), type: ghType(f), values: values(f) }];
  if (f.key === 'resume' || f.key === 'cover_letter') {
    fields.push({ name: `${f.key}_text`, type: 'textarea', values: [] });
  }
  return { description: f.helpText ?? null, label: f.label, required: f.required, fields };
}

type Fields = Variant['fields'];

function dataCompliance(consent: Fields) {
  if (!consent.length) return [];
  return [
    {
      type: 'gdpr',
      requires_consent: true,
      requires_processing_consent: consent.some((f) => f.key === 'gdpr_processing'),
      requires_retention_consent: consent.some((f) => f.key === 'gdpr_retention'),
      retention_period: null,
      demographic_data_consent_applies: false,
    },
  ];
}

function eeocCompliance(eeoc: Fields) {
  if (!eeoc.length) return [];
  return [
    { type: 'eeoc', description: 'Voluntary self-identification', questions: eeoc.map(question) },
  ];
}

function demographicSurvey(demo: Fields) {
  if (!demo.length) return null;
  return {
    header: 'Voluntary demographic survey',
    description: 'Responses are optional.',
    questions: demo.map((f, i) => ({
      id: 9000 + i,
      label: f.label,
      required: f.required,
      type: 'multiple_choice',
      answer_options: (f.options ?? []).map((label, j) => ({ id: j + 1, label, free_form: false })),
    })),
  };
}

/** Shape of `GET /v1/boards/{token}/jobs/{id}?questions=true` from the public Job Board API. */
export function greenhouseJob(
  variant: Variant,
  origin: string,
  token: string,
  withQuestions: boolean,
) {
  const id = Number(jobIdFor('greenhouse', variant.id));
  const base = {
    absolute_url: `${origin}/greenhouse/${token}/jobs/${id}`,
    data_compliance: [] as unknown[],
    internal_job_id: id + 1,
    location: { name: 'Remote - US' },
    metadata: null,
    id,
    updated_at: '2026-01-15T09:00:00-05:00',
    requisition_id: `REQ-${id % 10000}`,
    title: variant.title,
    first_published: '2026-01-02T09:00:00-05:00',
  };
  if (!withQuestions) return base;
  const consent = variant.fields.filter((f) => f.section === 'consent');
  const eeoc = variant.fields.filter((f) => f.section === 'eeoc');
  const demo = variant.fields.filter((f) => f.section === 'demographic');
  const rest = variant.fields.filter(
    (f) =>
      !['consent', 'eeoc', 'demographic', 'location'].includes(f.section) && f.key !== 'location',
  );
  return {
    ...base,
    content: `&lt;p&gt;${variant.description}&lt;/p&gt;`,
    departments: [{ id: 1, name: 'Engineering', child_ids: [], parent_id: null }],
    offices: [],
    data_compliance: dataCompliance(consent),
    questions: rest.map(question),
    location_questions: variant.fields.filter((f) => f.key === 'location').map(question),
    compliance: eeocCompliance(eeoc),
    demographic_questions: demographicSurvey(demo),
  };
}
