/**
 * Greenhouse Job Board API schema (`GET /v1/boards/{token}/jobs/{id}?questions=true`) to a
 * FormSchema. The response is untrusted: it is Zod-validated, and unknown field types become
 * `unsupported` fields that go to needs-you rather than being guessed.
 */
import { z } from 'zod';
import {
  fieldSignature,
  FormSchemaSchema,
  sectionSensitivity,
  type AtsMatch,
  type FieldAnswerType,
  type FieldFamily,
  type FieldSection,
  type FormField,
  type FormSchema,
  type JsonFetcher,
} from '@autopilot/ats-core';
import { sectionOfName, systemField } from './names.js';

const Value = z.object({
  label: z.string().max(500),
  value: z.union([z.number(), z.string().max(200)]),
});
const Field = z.object({
  name: z.string().min(1).max(300),
  type: z.string().max(60),
  values: z.array(Value).max(500).default([]),
});
const Question = z.object({
  label: z.string().max(1000),
  description: z.string().max(5000).nullish(),
  required: z.boolean().nullish(),
  fields: z.array(Field).min(1).max(10),
});
const Demographic = z.object({
  id: z.number(),
  label: z.string().max(1000),
  required: z.boolean().nullish(),
  type: z.string().max(60),
  answer_options: z
    .array(
      z.object({ id: z.number(), label: z.string().max(500), free_form: z.boolean().nullish() }),
    )
    .max(200),
});
const Compliance = z.object({
  type: z.string().max(60),
  requires_consent: z.boolean().nullish(),
  requires_processing_consent: z.boolean().nullish(),
  requires_retention_consent: z.boolean().nullish(),
});

export const GreenhouseJobSchema = z.object({
  id: z.number(),
  title: z.string().max(500),
  questions: z.array(Question).max(300).default([]),
  location_questions: z.array(Question).max(20).default([]),
  compliance: z
    .array(z.object({ type: z.string().max(60), questions: z.array(Question).max(50).default([]) }))
    .nullish(),
  demographic_questions: z.object({ questions: z.array(Demographic).max(100) }).nullish(),
  data_compliance: z.array(Compliance).max(10).nullish(),
});
export type GreenhouseJob = z.infer<typeof GreenhouseJobSchema>;

const YES_NO = /^(yes|no)$/i;

function familyOf(type: string, values: readonly { label: string }[]): FieldFamily {
  switch (type) {
    case 'input_text':
      return 'text';
    case 'textarea':
      return 'long_text';
    case 'input_file':
      return 'file';
    case 'multi_value_single_select':
      return 'single';
    case 'multi_value_multi_select':
      // A single "Yes" value is a checkbox.
      return values.length === 1 && /^yes$/i.test(values[0]?.label ?? '') ? 'boolean' : 'multi';
    default:
      return 'unsupported';
  }
}

export function answerTypeOf(
  family: FieldFamily,
  name: string,
  options: readonly string[],
): FieldAnswerType {
  switch (family) {
    case 'text':
      return name === 'email' ? 'email' : name === 'phone' ? 'phone' : 'text';
    case 'long_text':
      return 'long_text';
    case 'single':
      return options.length === 2 && options.every((o) => YES_NO.test(o))
        ? 'yes_no'
        : 'single_select';
    case 'multi':
      return 'multi_select';
    case 'boolean':
      return 'yes_no';
    case 'file':
    case 'unsupported':
      return family === 'file' ? 'file' : 'text';
  }
}

export function buildField(input: {
  name: string;
  label: string;
  description?: string | null | undefined;
  family: FieldFamily;
  options: { label: string; value: string }[];
  required: boolean;
  section?: FieldSection;
  labelKeyed?: boolean;
}): FormField {
  const sys = systemField(input.name);
  const section = input.section ?? sys?.section ?? sectionOfName(input.name);
  const labels = input.options.map((o) => o.label);
  const field: FormField = {
    key: input.name,
    signature: fieldSignature({
      ats: 'greenhouse',
      family: input.family,
      label: input.label,
      options: labels,
      ...(sys && !input.labelKeyed ? { systemName: input.name } : {}),
    }),
    label: input.label,
    family: input.family,
    answerType: answerTypeOf(input.family, input.name, labels),
    options: input.family === 'boolean' ? [] : input.options,
    required: input.required,
    section,
    sensitivity: sectionSensitivity(section),
  };
  return {
    ...field,
    ...(input.description ? { description: input.description.slice(0, 2000) } : {}),
    ...(sys?.intent !== undefined ? { knownIntent: sys.intent } : {}),
  };
}

function fromQuestion(q: z.infer<typeof Question>, section?: FieldSection): FormField {
  // Resume and cover letter carry a second "paste text" field; the first field is the control.
  const primary = q.fields[0] as z.infer<typeof Field>;
  const family = familyOf(primary.type, primary.values);
  return buildField({
    name: primary.name,
    label: q.label,
    description: q.description,
    family,
    options: primary.values.map((v) => ({ label: v.label, value: String(v.value) })),
    required: q.required ?? false,
    ...(section ? { section } : {}),
  });
}

export function greenhouseApiToSchema(job: GreenhouseJob): FormSchema {
  const fields: FormField[] = [
    ...job.questions.map((q) => fromQuestion(q)),
    ...job.location_questions.map((q) => fromQuestion(q)),
    ...(job.compliance ?? []).flatMap((c) => c.questions.map((q) => fromQuestion(q, 'eeoc'))),
    ...(job.demographic_questions?.questions ?? []).map((d) =>
      buildField({
        name: `demographic_${d.id}`,
        label: d.label,
        family:
          d.type === 'multiple_choice'
            ? 'single'
            : d.type === 'multi_select'
              ? 'multi'
              : 'unsupported',
        options: d.answer_options.map((o) => ({ label: o.label, value: String(o.id) })),
        required: d.required ?? false,
        section: 'demographic',
        labelKeyed: true,
      }),
    ),
  ];
  for (const c of job.data_compliance ?? []) {
    if (c.type !== 'gdpr' || !c.requires_consent) continue;
    fields.push(
      buildField({
        name: 'gdpr_processing_consent_given',
        label: 'Consent to processing of personal data',
        family: 'boolean',
        options: [],
        required: c.requires_processing_consent ?? false,
      }),
    );
    if (c.requires_retention_consent) {
      fields.push(
        buildField({
          name: 'gdpr_retention_consent_given',
          label: 'Consent to retention of personal data',
          family: 'boolean',
          options: [],
          required: false,
        }),
      );
    }
  }
  return FormSchemaSchema.parse({ version: 1, ats: 'greenhouse', source: 'api', fields });
}

export async function fetchGreenhouseSchema(
  job: AtsMatch,
  http: JsonFetcher,
): Promise<FormSchema | null> {
  const url = `${job.apiBase}/v1/boards/${encodeURIComponent(job.board)}/jobs/${encodeURIComponent(job.jobId)}?questions=true`;
  const res = await http(url);
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`greenhouse api status ${res.status}`);
  return greenhouseApiToSchema(GreenhouseJobSchema.parse(res.json));
}
