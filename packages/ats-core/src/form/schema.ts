/**
 * FormSchema (T-405, doc 04 section 6): what an application form asks, with no values.
 *
 * A schema comes from a vendor API (`source: 'api'`) or from a DOM snapshot (`source: 'dom'`).
 * Both describe a field by the same signature, so a plan built from the API schema is executed
 * against the live page by signature only. Nothing here holds what the user typed (TM-EXT-05).
 */
import { z } from 'zod';

export const ATS_KINDS = ['greenhouse', 'lever', 'ashby'] as const;
export type AtsKind = (typeof ATS_KINDS)[number];

/**
 * Who hosts a form (T-968 D1): an outside hiring system, or `autopilot` for a job an employer wrote
 * in the app (`source: 'native'`). Only schemas and plans carry it. `AtsKind` stays the three outside
 * systems, so no adapter, runner, extension or wire plan ever accepts `autopilot` (T-968 review
 * condition 2): a native application is delivered in the app (T-969), never filled on a page.
 */
export const FORM_HOSTS = [...ATS_KINDS, 'autopilot'] as const;
export type FormHost = (typeof FORM_HOSTS)[number];

/** How a schema was read: a vendor API, a DOM snapshot, or compiled from an in-app form (T-968). */
export const FORM_SOURCES = ['api', 'dom', 'native'] as const;
export type FormSource = (typeof FORM_SOURCES)[number];

/**
 * The control family is the coarse shape both sources agree on. It is part of the signature, so
 * it must not depend on details only one source knows (an `<input type=number>` is `text`).
 */
export const FIELD_FAMILIES = [
  'text',
  'long_text',
  'single',
  'multi',
  'boolean',
  'file',
  'unsupported',
] as const;
export type FieldFamily = (typeof FIELD_FAMILIES)[number];

export const FIELD_SECTIONS = ['standard', 'custom', 'eeoc', 'demographic', 'consent'] as const;
export type FieldSection = (typeof FIELD_SECTIONS)[number];

/** Mirrors packages/intents AnswerType (T-404 FieldShape.type). */
export const ANSWER_TYPES = [
  'text',
  'long_text',
  'yes_no',
  'single_select',
  'multi_select',
  'number',
  'money',
  'date',
  'url',
  'email',
  'phone',
  'file',
] as const;
export type FieldAnswerType = (typeof ANSWER_TYPES)[number];

const OptionSchema = z.object({
  label: z.string().max(500),
  /** The vendor's option value (an API id or a DOM value attribute); never user data. */
  value: z.string().max(500),
});
export type FieldOption = z.infer<typeof OptionSchema>;

/** Where a DOM-sourced field lives on the live page. API-sourced fields have none. */
const LocatorSchema = z.object({
  /** CSS selector of the control (the first input of a group). */
  selector: z.string().min(1).max(2000),
  /** Option label (as shown) -> selector of that option's input, for radio and checkbox groups. */
  options: z.record(z.string(), z.string().min(1).max(2000)).optional(),
  /** False when the control is hidden, zero-size or inside a hidden step (never filled). */
  visible: z.boolean(),
  /** True when the label/name pair occurs more than once (never filled: ambiguous). */
  duplicate: z.boolean().optional(),
});
export type FieldLocator = z.infer<typeof LocatorSchema>;

export const FormFieldSchema = z
  .object({
    /** The vendor's field name (e.g. `question_123`, `first_name`). S0. */
    key: z.string().min(1).max(300),
    signature: z.string().min(1).max(400),
    /** Label as shown; untrusted page text (S1 UF). */
    label: z.string().max(1000),
    description: z.string().max(2000).optional(),
    family: z.enum(FIELD_FAMILIES),
    answerType: z.enum(ANSWER_TYPES),
    options: z.array(OptionSchema).max(500),
    required: z.boolean(),
    maxLength: z.number().int().positive().optional(),
    accept: z.array(z.string().max(100)).max(50).optional(),
    section: z.enum(FIELD_SECTIONS),
    /** S3 for EEO and demographic sections (doc 05); S1 otherwise. */
    sensitivity: z.enum(['S1', 'S3']),
    /** Intent fixed by the vendor's field name (exact mapping, not a guess). */
    knownIntent: z.string().max(100).optional(),
    locator: LocatorSchema.optional(),
  })
  .strict();
export type FormField = z.infer<typeof FormFieldSchema>;

export const FormSchemaSchema = z
  .object({
    version: z.literal(1),
    ats: z.enum(FORM_HOSTS),
    source: z.enum(FORM_SOURCES),
    fields: z.array(FormFieldSchema).max(500),
  })
  .strict()
  // A native schema is an in-app job and nothing else (T-968 D1): an adapter-read or cached schema can
  // never claim `autopilot`, and a compiled native form can never claim an outside host.
  .superRefine((s, ctx) => {
    if ((s.source === 'native') !== (s.ats === 'autopilot'))
      ctx.addIssue({
        code: 'custom',
        path: ['source'],
        message: "source 'native' goes with ats 'autopilot', and only with it",
      });
  });
export type FormSchema = z.infer<typeof FormSchemaSchema>;

/** A posting an adapter recognised from its URL. */
export interface AtsMatch {
  readonly ats: AtsKind;
  /** Company board token or slug. */
  readonly board: string;
  readonly jobId: string;
  /** Base URL of the vendor's public API for this board (fixture origin in tests). */
  readonly apiBase: string;
  /** Canonical hosted application URL. */
  readonly applyUrl: string;
}

export function sectionSensitivity(section: FieldSection): 'S1' | 'S3' {
  return section === 'eeoc' || section === 'demographic' ? 'S3' : 'S1';
}
