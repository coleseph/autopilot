/**
 * Bridges between the form engine and T-404 answer preparation (T-405 part 2):
 *
 * - `fieldShapeOf`: FormField -> the value-free FieldShape `prepareAnswers` decides on.
 * - `mappingTrust`: how far a cached `field_mappings` row may be trusted (AB-16, TM-LLM-06).
 * - `fillContextFromAnswers`: ready `application_answers` rows + decrypted refs + files ->
 *   FillContext for the pure planner, deciding which mappings are exact (the S3 rule).
 */
import type { FieldShape, PreparedAnswer } from '@autopilot/core';
import type { FormField, FormSchema } from '../form/schema.js';
import type { FieldAnswer, FileHandle, FillContext, MappingTrust, RefValue } from './types.js';

export function fieldShapeOf(field: FormField): FieldShape {
  const questionText = field.description ? `${field.label}\n${field.description}` : field.label;
  return {
    signature: field.signature,
    type: field.answerType,
    required: field.required,
    questionText: questionText.slice(0, 2000),
    ...(field.options.length ? { options: field.options.map((o) => o.label) } : {}),
    ...(field.maxLength !== undefined ? { maxLength: field.maxLength } : {}),
  };
}

/** A cached signature -> intent row (packages/db field_mappings). */
export interface CachedMapping {
  readonly signature: string;
  readonly intentKey: string | null;
  readonly confidence: number | null;
  readonly evidenceCount: number;
  readonly reviewed: boolean;
}

/** Confirmations before an unreviewed mapping may be used without asking (AB-16). */
export const MAPPING_CONFIRMATIONS_K = 5;
export const MAPPING_AUTO_CONFIDENCE = 0.95;

/**
 * - `exact`: a person reviewed it. The only cache state that can carry S3 answers.
 * - `trusted`: >= 0.95 confidence with k confirmations: usable for non-S3 fields in Auto.
 * - `suggested`: anything else: a hint for the matcher, never trusted on its own.
 */
export function mappingTrust(m: CachedMapping): 'exact' | 'trusted' | 'suggested' {
  if (m.intentKey === null) return 'suggested';
  if (m.reviewed) return 'exact';
  if ((m.confidence ?? 0) >= MAPPING_AUTO_CONFIDENCE && m.evidenceCount >= MAPPING_CONFIRMATIONS_K)
    return 'trusted';
  return 'suggested';
}

/** A ready application_answers row (packages/db loadReadyAnswers). */
export interface ReadyAnswerLike {
  readonly fieldSignature: string;
  readonly intentKey: string | null;
  readonly decision: 'stored' | 'derive' | 'compose_text' | 'skip_optional' | 'needs_you';
  readonly source: string | null;
  readonly answerRef: string | null;
  readonly value: string | null;
  readonly factIds: readonly string[];
}

type StoredSource = Extract<PreparedAnswer, { kind: 'ref' }>['source'];
const STORED_SOURCES: readonly StoredSource[] = [
  'account',
  'profile_override',
  'user_answer',
  'pack',
];

/** Stored rows that carry the person's own typed text instead of a reference. */
const TYPED_SOURCES: ReadonlySet<string> = new Set(['needs_you', 'question_answer']);

function storedSource(s: string | null): StoredSource {
  return STORED_SOURCES.find((x) => x === s) ?? 'user_answer';
}

function prepared(
  a: ReadyAnswerLike,
  isS3Intent: ((key: string) => boolean) | undefined,
): FieldAnswer['prepared'] {
  switch (a.decision) {
    case 'stored':
      // T-410: an answer typed on the needs-you screen is stored as text, with no reference.
      // T-956: so is the person's saved answer to the same question (intents savedAnswerFor).
      if (a.answerRef === null && a.value !== null && TYPED_SOURCES.has(a.source ?? '')) {
        // Typed text never answers an S3 intent, even on a field the form calls S1. Without the
        // caller's S3 test, a typed answer to any mapped intent is refused (fail closed).
        if (a.intentKey !== null && (isS3Intent === undefined || isS3Intent(a.intentKey)))
          return { kind: 'needs_you', reason: 's3_not_exact' };
        return { kind: 'value', value: a.value, source: 'user_answer', factIds: [] };
      }
      if (a.answerRef === null) return { kind: 'needs_you', reason: 'ref_missing' };
      return { kind: 'ref', ref: a.answerRef, source: storedSource(a.source) };
    case 'derive':
    case 'compose_text':
      if (a.value === null) return { kind: 'needs_you', reason: 'no_answer' };
      return {
        kind: 'value',
        value: a.value,
        source: a.decision === 'derive' ? 'derived' : 'composed',
        factIds: a.factIds,
      };
    case 'skip_optional':
      return { kind: 'skip_optional' };
    case 'needs_you':
      return { kind: 'needs_you', reason: 'needs_you' };
  }
}

/**
 * Exact when the vendor's fixed field name fixes the intent, or a reviewed cache row maps this
 * signature to the same intent. Fuzzy, embedding and model matches are never exact.
 */
export function isExactMapping(
  field: FormField,
  intentKey: string | null,
  mapping: CachedMapping | undefined,
): boolean {
  if (intentKey === null) return false;
  if (field.knownIntent !== undefined) return field.knownIntent === intentKey;
  return (
    mapping !== undefined && mappingTrust(mapping) === 'exact' && mapping.intentKey === intentKey
  );
}

/**
 * The trust of one field's mapping: the vendor's fixed name or a reviewed row is exact, a
 * well-confirmed row is trusted, anything else (fuzzy, embedding, model, no row) is suggested.
 */
export function trustOf(
  field: FormField,
  intentKey: string | null,
  mapping: CachedMapping | undefined,
): MappingTrust {
  if (intentKey === null) return 'suggested';
  if (field.knownIntent !== undefined)
    return field.knownIntent === intentKey ? 'exact' : 'suggested';
  if (mapping === undefined || mapping.intentKey !== intentKey) return 'suggested';
  return mappingTrust(mapping);
}

export function fillContextFromAnswers(
  schema: FormSchema,
  answers: readonly ReadyAnswerLike[],
  sources: {
    readonly mappings: ReadonlyMap<string, CachedMapping>;
    readonly refs: ReadonlyMap<string, RefValue>;
    readonly files: ReadonlyMap<string, FileHandle>;
    /** Whether an intent is S3 (unknown keys must answer true). Typed text never fills one. */
    readonly isS3Intent?: (key: string) => boolean;
  },
): FillContext {
  const fields = new Map(schema.fields.map((f) => [f.signature, f]));
  const out = new Map<string, FieldAnswer>();
  for (const a of answers) {
    const field = fields.get(a.fieldSignature);
    if (field === undefined) continue; // an answer for a field the form no longer has
    const mapping = sources.mappings.get(a.fieldSignature);
    out.set(a.fieldSignature, {
      intent: a.intentKey,
      exact: isExactMapping(field, a.intentKey, mapping),
      trust: trustOf(field, a.intentKey, mapping),
      prepared: prepared(a, sources.isS3Intent),
    });
  }
  return { answers: out, refs: sources.refs, files: sources.files };
}
