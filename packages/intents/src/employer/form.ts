/**
 * An employer's in-app form (T-968 D1, D2, D4): the draft an employer edits, and the compiler that
 * turns it into the existing `FormSchema` with `ats: 'autopilot'` and `source: 'native'`.
 *
 * - A library question compiles to a field whose `knownIntent` is its library intent, so a saved
 *   answer fills it with no guess (AC 1).
 * - A custom question has one of seven fixed types and carries no intent: the candidate side maps it
 *   the way it maps any other form's question.
 * - The self-ID block compiles to its fixed questions, in the S3 sections.
 * - Compiling is pure and deterministic: the same draft always gives the same schema and hash.
 */
import { createHash } from 'node:crypto';
import {
  fieldSignature,
  FormSchemaSchema,
  sectionSensitivity,
  type FieldFamily,
  type FieldSection,
  type FormField,
  type FormSchema,
} from '@autopilot/ats-core';
import { z } from 'zod';
import { CERTIFICATION_WORDS } from '../certification-words.js';
import { createLexicon } from '../lexicon.js';
import { normalizeQuestion } from '../normalize.js';
import { intentByKey, TAXONOMY } from '../taxonomy/index.js';
import type { AnswerType } from '../types.js';
import { EMPLOYER_LIBRARY_VERSION, libraryEntry, type LibraryEntry } from './library.js';
import { evaluateQuestion, QUESTION_RULES, type QuestionVerdict } from './question-rules.js';
import { CURRENT_SELF_ID_BLOCK, SELF_ID_BLOCKS, type SelfIdQuestion } from './self-id.js';

/** Caps per form (T-968 D4). The self-ID block counts toward the field cap. */
export const NATIVE_FORM_CAPS = { library: 60, custom: 30, fields: 80 } as const;

export const CUSTOM_TYPES = [
  'short_text',
  'long_text',
  'single',
  'multi',
  'number',
  'date',
  'file',
] as const;
export type CustomType = (typeof CUSTOM_TYPES)[number];

const QuestionId = z.string().regex(/^[a-z0-9_-]{1,40}$/);
const Label = z.string().trim().min(1).max(300);

const LibraryQuestionSchema = z.strictObject({
  kind: z.literal('library'),
  id: QuestionId,
  intent: z.string().min(1).max(100),
  required: z.boolean(),
});

const CustomQuestionSchema = z
  .strictObject({
    kind: z.literal('custom'),
    id: QuestionId,
    type: z.enum(CUSTOM_TYPES),
    label: Label,
    help: z.string().trim().max(1000).optional(),
    required: z.boolean(),
    options: z.array(z.string().trim().min(1).max(200)).min(2).max(50).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
  })
  .superRefine((q, ctx) => {
    const choice = q.type === 'single' || q.type === 'multi';
    if (choice !== (q.options !== undefined))
      ctx.addIssue({ code: 'custom', message: 'options are required for, and only for, choices' });
    if (q.options !== undefined && new Set(q.options).size !== q.options.length)
      ctx.addIssue({ code: 'custom', message: 'options must be distinct' });
    if (q.type !== 'number' && (q.min !== undefined || q.max !== undefined))
      ctx.addIssue({ code: 'custom', message: 'min and max are for number questions only' });
    if (q.min !== undefined && q.max !== undefined && q.min > q.max)
      ctx.addIssue({ code: 'custom', message: 'min must not exceed max' });
  });

export const NativeFormDraftSchema = z
  .strictObject({
    libraryVersion: z.literal(EMPLOYER_LIBRARY_VERSION),
    questions: z.array(z.union([LibraryQuestionSchema, CustomQuestionSchema])).max(90),
    selfId: z.boolean(),
  })
  .superRefine((d, ctx) => {
    const ids = d.questions.map((q) => q.id);
    if (new Set(ids).size !== ids.length)
      ctx.addIssue({ code: 'custom', message: 'question ids must be distinct' });
    const lib = d.questions.filter((q) => q.kind === 'library');
    if (new Set(lib.map((q) => q.intent)).size !== lib.length)
      ctx.addIssue({ code: 'custom', message: 'a library question may appear once' });
    for (const q of lib)
      if (libraryEntry(q.intent) === undefined)
        ctx.addIssue({ code: 'custom', message: `not a library question: ${q.intent}` });
    const custom = d.questions.length - lib.length;
    const selfIdFields = d.selfId
      ? (SELF_ID_BLOCKS[CURRENT_SELF_ID_BLOCK]?.questions.length ?? 0)
      : 0;
    if (lib.length > NATIVE_FORM_CAPS.library)
      ctx.addIssue({ code: 'custom', message: 'too_many_questions: library' });
    if (custom > NATIVE_FORM_CAPS.custom)
      ctx.addIssue({ code: 'custom', message: 'too_many_questions: custom' });
    if (d.questions.length + selfIdFields > NATIVE_FORM_CAPS.fields)
      ctx.addIssue({ code: 'custom', message: 'too_many_questions: fields' });
  });
export type NativeFormDraft = z.infer<typeof NativeFormDraftSchema>;
type CustomQuestion = z.infer<typeof CustomQuestionSchema>;

const FILE_ACCEPT = ['.pdf', '.docx'] as const;
const YES_NO = ['Yes', 'No'] as const;

function familyOf(
  type: AnswerType,
  section: FieldSection,
  options: readonly string[],
): FieldFamily {
  switch (type) {
    case 'long_text':
      return 'long_text';
    case 'single_select':
      return 'single';
    case 'multi_select':
      return 'multi';
    case 'file':
      return 'file';
    case 'yes_no':
      // A consent is one checkbox; any other yes-or-no question is two choices.
      return section === 'consent' && options.length === 0 ? 'boolean' : 'single';
    default:
      return 'text';
  }
}

function field(input: {
  key: string;
  label: string;
  description?: string;
  answerType: AnswerType;
  options: readonly string[];
  required: boolean;
  section: FieldSection;
  knownIntent?: string;
  maxLength?: number;
  accept?: readonly string[];
}): FormField {
  const options =
    input.answerType === 'yes_no' && input.options.length === 0 && input.section !== 'consent'
      ? YES_NO
      : input.options;
  const family = familyOf(input.answerType, input.section, options);
  return {
    key: input.key,
    signature: fieldSignature({
      ats: 'autopilot',
      family,
      // Library and self-ID fields have a fixed meaning, so they are keyed by name; a custom
      // question is keyed by its wording, as on any other form.
      ...(input.knownIntent !== undefined ? { systemName: input.key } : {}),
      label: input.label,
      options,
    }),
    label: input.label,
    ...(input.description !== undefined ? { description: input.description } : {}),
    family,
    answerType: input.answerType,
    options: options.map((o) => ({ label: o, value: o })),
    required: input.required,
    ...(input.maxLength !== undefined ? { maxLength: input.maxLength } : {}),
    ...(input.accept !== undefined ? { accept: [...input.accept] } : {}),
    section: input.section,
    sensitivity: sectionSensitivity(input.section),
    ...(input.knownIntent !== undefined ? { knownIntent: input.knownIntent } : {}),
  };
}

function libraryField(entry: LibraryEntry, required: boolean): FormField {
  return field({
    key: `lib_${entry.intent}`,
    label: entry.wording,
    answerType: entry.answerType,
    options: entry.options ?? [],
    required,
    section: entry.section,
    knownIntent: entry.intent,
    ...(entry.answerType === 'file' ? { accept: FILE_ACCEPT } : {}),
  });
}

const CUSTOM_ANSWER: Readonly<Record<CustomType, AnswerType>> = {
  short_text: 'text',
  long_text: 'long_text',
  single: 'single_select',
  multi: 'multi_select',
  number: 'number',
  date: 'date',
  file: 'file',
};

function customField(q: CustomQuestion): FormField {
  return field({
    key: `custom_${q.id}`,
    label: q.label,
    ...(q.help !== undefined && q.help !== '' ? { description: q.help } : {}),
    answerType: CUSTOM_ANSWER[q.type],
    options: q.options ?? [],
    required: q.required,
    section: 'custom',
    ...(q.type === 'short_text' ? { maxLength: 300 } : {}),
    ...(q.type === 'long_text' ? { maxLength: 5000 } : {}),
    ...(q.type === 'file' ? { accept: FILE_ACCEPT } : {}),
  });
}

function selfIdField(q: SelfIdQuestion): FormField {
  const section: FieldSection = q.intent.startsWith('eeo_') ? 'eeoc' : 'demographic';
  return field({
    key: `selfid_${q.intent}`,
    label: q.wording,
    answerType: q.answerType,
    options: q.options,
    required: false,
    section,
    knownIntent: q.intent,
  });
}

const LEXICON = createLexicon(TAXONOMY);

/** The words the matcher and the register read for a custom question. */
function questionText(q: CustomQuestion): string {
  return [q.label, q.help ?? '', ...(q.options ?? [])].filter((t) => t !== '').join('\n');
}

/** The lexicon's intent for a custom question, or null. The embedding stage runs later (part 4). */
function lexiconIntent(q: CustomQuestion): string | null {
  const hit = LEXICON.match(normalizeQuestion(questionText(q)));
  return hit.kind === 'hit' ? hit.intent : null;
}

/** Intents the register names a rule for: their consent wording is the register's to judge. */
const REGISTER_INTENTS: ReadonlySet<string> = new Set(QUESTION_RULES.flatMap((r) => r.intents));

/** The library entry that certifies an in-app form (T-968 condition 3). */
const ATTESTATION = 'accuracy_attestation';

/** Blocks with `use_library_attestation`, keeping any codes the register already gave. */
function attestationBlock(result: QuestionVerdict): QuestionVerdict {
  const codes = result.verdict === 'allow' ? [] : result.codes;
  return { verdict: 'block', codes: [...codes, 'use_library_attestation'] };
}

export interface QuestionFinding {
  readonly id: string;
  readonly result: QuestionVerdict;
  /** A library question with the same meaning, suggested so candidates' answers fit (D5). */
  readonly useLibrary?: string;
}

/**
 * The register's findings for a draft, at save and at publish (D5). `places` are the job's places
 * (`US-CA`, or `US-*` for remote anywhere in the US). Library questions are never refused here:
 * the library holds no blocked or flagged intent, which a test pins.
 */
export function checkNativeForm(
  draft: NativeFormDraft,
  places: readonly string[],
): QuestionFinding[] {
  const out: QuestionFinding[] = [];
  for (const q of draft.questions) {
    if (q.kind === 'library') continue;
    const intent = lexiconIntent(q);
    const text = questionText(q);
    // cole's rule: only the library attestation certifies an in-app form. A custom question that
    // certifies is blocked and pointed at the library: by its intent, or by the shared certification
    // words, whatever intent the lexicon guessed. Only a question the lexicon maps to an intent the
    // register itself rules on (a background-check consent) is left to the register's place rules.
    if (
      certifying(intent) ||
      (!REGISTER_INTENTS.has(intent ?? '') && CERTIFICATION_WORDS.test(normalizeQuestion(text)))
    ) {
      out.push({
        id: q.id,
        result: attestationBlock(evaluateQuestion({ text, intent, places })),
        useLibrary: ATTESTATION,
      });
      continue;
    }
    const result = evaluateQuestion({ text, intent, places });
    const useLibrary =
      result.verdict === 'allow' && intent !== null && libraryEntry(intent) !== undefined
        ? intent
        : undefined;
    if (result.verdict !== 'allow' || useLibrary !== undefined)
      out.push({ id: q.id, result, ...(useLibrary !== undefined ? { useLibrary } : {}) });
  }
  return out;
}

export interface CompiledNativeForm {
  readonly schema: FormSchema;
  /** True when any question certifies something about the application (T-968 condition 3). */
  readonly certifies: boolean;
  readonly selfIdBlock: string | null;
  /**
   * The keys of the self-ID block's fields. In-app delivery (T-969 D12) refuses a shared copy that answers
   * any of them, by this set and never by a key prefix.
   */
  readonly selfIdKeys: readonly string[];
  /** SHA-256 of the canonical schema JSON; equal drafts give equal hashes (D8). */
  readonly contentHash: string;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function certifying(intent: string | null): boolean {
  return intent !== null && intentByKey(intent)?.certifies === 'application';
}

/** Compiles a parsed draft. Throws on a draft that does not parse: callers parse at the boundary. */
export function compileNativeForm(input: NativeFormDraft): CompiledNativeForm {
  const draft = NativeFormDraftSchema.parse(input);
  const fields: FormField[] = [];
  let certifies = false;
  for (const q of draft.questions) {
    if (q.kind === 'library') {
      const entry = libraryEntry(q.intent);
      if (entry === undefined) throw new Error(`not a library question: ${q.intent}`);
      fields.push(libraryField(entry, q.required));
      certifies ||= certifying(entry.intent);
    } else {
      fields.push(customField(q));
      certifies ||= certifying(lexiconIntent(q));
    }
  }
  const block = draft.selfId ? SELF_ID_BLOCKS[CURRENT_SELF_ID_BLOCK] : undefined;
  const selfIdKeys: string[] = [];
  for (const q of block?.questions ?? []) {
    const f = selfIdField(q);
    fields.push(f);
    selfIdKeys.push(f.key);
  }
  const schema = FormSchemaSchema.parse({ version: 1, ats: 'autopilot', source: 'native', fields });
  const contentHash = createHash('sha256').update(canonical(schema)).digest('hex');
  return { schema, certifies, selfIdBlock: block?.key ?? null, selfIdKeys, contentHash };
}
