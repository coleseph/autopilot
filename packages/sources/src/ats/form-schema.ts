/**
 * FormSchema captured from an ATS API (T-302). The Greenhouse job endpoint with
 * `questions=true` returns the whole application form, so we store its shape
 * (labels, types, options, required flags) without a browser. T-405 consumes it.
 *
 * Fields in the `eeo` and `demographic` categories are marked `sensitive`: the
 * answers are S3 (T-005) and must never be logged or sent to a model. The schema
 * only carries the questions, never answers.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

export const FORM_FIELD_TYPES = [
  'text',
  'textarea',
  'file',
  'single_select',
  'multi_select',
  'boolean',
  'hidden',
] as const;
export const FORM_FIELD_CATEGORIES = [
  'standard',
  'location',
  'compliance',
  'eeo',
  'demographic',
  'data_consent',
] as const;

export const FormFieldSchema = z
  .object({
    name: z.string().min(1).max(200),
    label: z.string().max(1000),
    type: z.enum(FORM_FIELD_TYPES),
    required: z.boolean(),
    category: z.enum(FORM_FIELD_CATEGORIES),
    /** True when answers are S3 (EEO, disability, veteran, demographic). */
    sensitive: z.boolean(),
    options: z
      .array(z.object({ label: z.string().max(500), value: z.string().max(500) }).strict())
      .max(500)
      .optional(),
  })
  .strict();
export type FormField = z.infer<typeof FormFieldSchema>;

export const FormSchemaSchema = z
  .object({
    v: z.literal(1),
    ats: z.string().min(1).max(40),
    source: z.literal('api'),
    /** Stable hash of the field shapes (not the job), so identical forms share one stored schema. */
    signature: z.string().length(64),
    fields: z.array(FormFieldSchema).max(500),
  })
  .strict();
export type FormSchema = z.infer<typeof FormSchemaSchema>;

export function isSensitiveCategory(category: FormField['category']): boolean {
  return category === 'eeo' || category === 'demographic';
}

/** Order-insensitive hash over name, type, required, normalized label and option values. */
export function formSignature(ats: string, fields: readonly FormField[]): string {
  const rows = fields
    .map((f) =>
      JSON.stringify([
        f.name,
        f.type,
        f.required,
        f.category,
        f.label.trim().toLowerCase().replace(/\s+/g, ' '),
        (f.options ?? []).map((o) => o.value).sort(),
      ]),
    )
    .sort();
  return createHash('sha256')
    .update(`${ats}\n${rows.join('\n')}`)
    .digest('hex');
}

export function buildFormSchema(ats: string, fields: readonly FormField[]): FormSchema {
  return FormSchemaSchema.parse({
    v: 1,
    ats,
    source: 'api',
    signature: formSignature(ats, fields),
    fields,
  });
}
