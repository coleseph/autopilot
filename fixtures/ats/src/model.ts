import { z } from 'zod';

export const VENDORS = ['greenhouse', 'lever', 'ashby'] as const;
export type Vendor = (typeof VENDORS)[number];

/**
 * `captcha` is an invisible check that turns into a puzzle on submit. T-954 adds two that only
 * the `?challenge=` flag selects: `captcha-passive` (an invisible check that never asks anything,
 * so the site accepts the post) and `captcha-visible` (a checkbox widget shown from the start).
 */
export const CHALLENGES = [
  'none',
  'captcha',
  'email-code',
  'login',
  'captcha-passive',
  'captcha-visible',
] as const;
export type Challenge = (typeof CHALLENGES)[number];

export const FIELD_KINDS = [
  'text',
  'textarea',
  'email',
  'tel',
  'url',
  'number',
  'date',
  'select',
  'multiselect',
  'radio',
  'checkbox',
  'file',
  'consent',
] as const;
export type FieldKind = (typeof FIELD_KINDS)[number];

export const SECTIONS = ['standard', 'custom', 'eeoc', 'demographic', 'consent'] as const;
export type Section = (typeof SECTIONS)[number];

export const FieldDefSchema = z
  .object({
    key: z.string().regex(/^[a-z][a-z0-9_]*$/),
    label: z.string().min(1).max(300),
    kind: z.enum(FIELD_KINDS),
    section: z.enum(SECTIONS).default('custom'),
    required: z.boolean().default(false),
    options: z.array(z.string().min(1)).optional(),
    pattern: z.string().optional(),
    patternMessage: z.string().optional(),
    maxLength: z.number().int().positive().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    page: z.number().int().min(0).default(0),
    accept: z.array(z.string()).optional(),
    maxBytes: z.number().int().positive().optional(),
    helpText: z.string().optional(),
  })
  .refine(
    (f) => !['select', 'multiselect', 'radio'].includes(f.kind) || (f.options?.length ?? 0) > 0,
    {
      error: 'choice fields need options',
    },
  );
export type FieldDef = z.infer<typeof FieldDefSchema>;

export const VariantSchema = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9-]*$/),
    title: z.string().min(1),
    description: z.string(),
    fields: z.array(FieldDefSchema).min(1),
    challenge: z.enum(CHALLENGES).default('none'),
    pageTitles: z.array(z.string()).optional(),
    closed: z.boolean().default(false),
  })
  .superRefine((v, ctx) => {
    const seen = new Set<string>();
    for (const f of v.fields) {
      if (seen.has(f.key))
        ctx.addIssue({ code: 'custom', message: `duplicate field key ${f.key}` });
      seen.add(f.key);
    }
  });
export type Variant = z.infer<typeof VariantSchema>;

export type FieldValue = string | string[];
export interface UploadedFile {
  filename: string;
  contentType: string;
  size: number;
  sha256: string;
}

export type Outcome = 'accepted' | 'rejected_validation' | 'blocked_challenge';

export interface Submission {
  id: string;
  vendor: Vendor;
  variantId: string;
  jobId: string;
  receivedAt: string;
  challenge: Challenge;
  outcome: Outcome;
  /** Field values keyed by the vendor's real input names. */
  values: Record<string, FieldValue>;
  files: Record<string, UploadedFile>;
  errors: Record<string, string>;
}

export function parseVariants(raw: unknown[]): Variant[] {
  const variants = raw.map((r) => VariantSchema.parse(r));
  const ids = new Set<string>();
  for (const v of variants) {
    if (ids.has(v.id)) throw new Error(`duplicate variant id ${v.id}`);
    ids.add(v.id);
  }
  return variants;
}
