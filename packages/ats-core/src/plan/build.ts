/**
 * buildFillPlan (T-405): FormSchema + FillContext -> FillPlan. Pure and deterministic, so the
 * same plan is unit-tested once and executed by the extension or by Playwright. Anything it
 * cannot place exactly becomes needs-you; it never guesses (doc 04 section 6).
 *
 * S3 rule (TM-TLR-03): a value goes into an EEO or demographic field, or any S3 value goes
 * anywhere, only from a stored reference whose intent is exactly the field's mapped intent,
 * and only when that mapping is exact (vendor field name or reviewed mapping).
 */
import { normalizeLabel } from '../form/signature.js';
import type { FormField, FormSchema } from '../form/schema.js';
import type {
  FieldAnswer,
  FillContext,
  FillOp,
  FillPlan,
  OpSensitivity,
  OpSource,
  PlanNeedsYou,
  PlanNeedsYouReason,
  PlanValue,
  RefValue,
} from './types.js';

type Resolved =
  | { readonly ok: true; readonly op: FillOp }
  | { readonly ok: false; readonly skip: true; readonly reason: string }
  | { readonly ok: false; readonly skip: false; readonly reason: PlanNeedsYouReason };

const YES = new Set(['yes', 'y', 'true', '1', 'on']);
const NO = new Set(['no', 'n', 'false', '0', 'off']);

function needsYou(reason: PlanNeedsYouReason): Resolved {
  return { ok: false, skip: false, reason };
}

function unanswered(field: FormField, reason: PlanNeedsYouReason): Resolved {
  return field.required ? needsYou(reason) : { ok: false, skip: true, reason };
}

function asBoolean(v: PlanValue): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const n = normalizeLabel(v);
    if (YES.has(n)) return true;
    if (NO.has(n)) return false;
  }
  return null;
}

function matchOption(field: FormField, v: string): string | null {
  const want = normalizeLabel(v);
  if (want === '') return null;
  const hits = field.options.filter((o) => normalizeLabel(o.label) === want);
  return hits.length === 1 && hits[0] ? hits[0].label : null;
}

type ShapedOp =
  | { readonly kind: 'type'; readonly value: string }
  | { readonly kind: 'choose'; readonly option: string }
  | { readonly kind: 'choose_many'; readonly options: readonly string[] }
  | { readonly kind: 'check'; readonly checked: boolean };
type Shaped =
  | { readonly ok: true; readonly op: ShapedOp }
  | { readonly ok: false; readonly reason: PlanNeedsYouReason };

function shape(field: FormField, value: PlanValue): Shaped {
  switch (field.family) {
    case 'text':
    case 'long_text': {
      if (typeof value === 'boolean' || Array.isArray(value))
        return { ok: false, reason: 'type_mismatch' };
      const text = String(value);
      if (text.trim() === '') return { ok: false, reason: 'no_answer' };
      // Never truncate: a cut answer could change its meaning.
      if (field.maxLength !== undefined && text.length > field.maxLength)
        return { ok: false, reason: 'too_long' };
      return { ok: true, op: { kind: 'type', value: text } };
    }
    case 'single': {
      if (Array.isArray(value)) {
        const only: unknown = value.length === 1 ? value[0] : undefined;
        if (typeof only !== 'string') return { ok: false, reason: 'type_mismatch' };
        return shape(field, only);
      }
      const b = typeof value === 'boolean' ? value : null;
      const label = matchOption(field, b === null ? String(value) : b ? 'Yes' : 'No');
      return label === null
        ? { ok: false, reason: 'option_unmapped' }
        : { ok: true, op: { kind: 'choose', option: label } };
    }
    case 'multi': {
      const raw: readonly unknown[] | null = Array.isArray(value)
        ? value
        : typeof value === 'string'
          ? [value]
          : null;
      if (raw === null || raw.length === 0 || raw.some((x) => typeof x !== 'string'))
        return { ok: false, reason: 'type_mismatch' };
      const list = raw as readonly string[];
      const labels: string[] = [];
      for (const item of list) {
        const label = matchOption(field, item);
        if (label === null) return { ok: false, reason: 'option_unmapped' };
        if (!labels.includes(label)) labels.push(label);
      }
      return { ok: true, op: { kind: 'choose_many', options: labels } };
    }
    case 'boolean': {
      const b = asBoolean(value);
      if (b === null) return { ok: false, reason: 'type_mismatch' };
      if (!b && field.required) return { ok: false, reason: 'consent_not_given' };
      return { ok: true, op: { kind: 'check', checked: b } };
    }
    case 'file':
    case 'unsupported':
      return { ok: false, reason: 'type_mismatch' };
  }
}

function opSensitivity(
  field: FormField,
  ref: RefValue | undefined,
  source: OpSource,
): OpSensitivity {
  if (field.sensitivity === 'S3' || ref?.sensitivity === 'S3') return 'S3';
  // Typed text (a value, not a reference) is S2: we cannot know it is less.
  if (
    ref?.sensitivity === 'S2' ||
    source === 'composed' ||
    (ref === undefined && source === 'user_answer')
  )
    return 'S2';
  return 'S1';
}

/** The S3 rule. Returns null when the answer may be used. */
function s3Violation(
  field: FormField,
  answer: FieldAnswer,
  ref: RefValue | undefined,
): PlanNeedsYouReason | null {
  const s3 = field.sensitivity === 'S3' || ref?.sensitivity === 'S3';
  if (!s3) return null;
  const p = answer.prepared;
  if (p.kind !== 'ref' || ref === undefined) return 's3_not_exact';
  if (!answer.exact || answer.intent === null || ref.intent !== answer.intent)
    return 's3_not_exact';
  if (field.knownIntent !== undefined && field.knownIntent !== answer.intent) return 's3_not_exact';
  return null;
}

function resolveField(field: FormField, ctx: FillContext): Resolved {
  if (field.family === 'unsupported') return unanswered(field, 'unsupported_field');
  const answer = ctx.answers.get(field.signature);
  if (answer === undefined) return unanswered(field, 'no_answer');
  const p = answer.prepared;
  if (p.kind === 'needs_you') return needsYou(p.reason);
  if (p.kind === 'skip_optional') return unanswered(field, 'no_answer');

  const ref = p.kind === 'ref' ? ctx.refs.get(p.ref) : undefined;
  const source: OpSource = p.source;
  const factIds = p.kind === 'value' ? p.factIds : [];
  const base = { signature: field.signature, label: field.label, source, factIds };

  if (field.family === 'file') {
    if (p.kind !== 'ref') return needsYou('type_mismatch');
    const file = ctx.files.get(p.ref);
    if (file === undefined) return unanswered(field, 'file_missing');
    if (field.accept?.length) {
      const ext = file.name.toLowerCase().split('.').pop() ?? '';
      if (!field.accept.some((a) => a.replace(/^\./, '').toLowerCase() === ext))
        return needsYou('type_mismatch');
    }
    return {
      ok: true,
      op: { ...base, sensitivity: opSensitivity(field, undefined, source), kind: 'attach', file },
    };
  }

  if (p.kind === 'ref' && ref === undefined) return unanswered(field, 'ref_missing');
  const violation = s3Violation(field, answer, ref);
  if (violation !== null) return needsYou(violation);
  const value = p.kind === 'ref' ? (ref as RefValue).value : p.value;
  const shaped = shape(field, value);
  if (!shaped.ok)
    return shaped.reason === 'no_answer' ? unanswered(field, 'no_answer') : needsYou(shaped.reason);
  const op: FillOp = { ...base, sensitivity: opSensitivity(field, ref, source), ...shaped.op };
  return { ok: true, op };
}

export function buildFillPlan(schema: FormSchema, ctx: FillContext): FillPlan {
  const ops: FillOp[] = [];
  const needs: PlanNeedsYou[] = [];
  const skipped: { signature: string; reason: string }[] = [];
  const seen = new Set<string>();
  for (const field of schema.fields) {
    // Two fields with one signature cannot be told apart at fill time: ask the user.
    if (seen.has(field.signature)) {
      needs.push({
        signature: field.signature,
        label: field.label,
        required: field.required,
        reason: 'duplicate_signature',
      });
      continue;
    }
    seen.add(field.signature);
    const r = resolveField(field, ctx);
    if (r.ok) ops.push(r.op);
    else if (r.skip) skipped.push({ signature: field.signature, reason: r.reason });
    else
      needs.push({
        signature: field.signature,
        label: field.label,
        required: field.required,
        reason: r.reason,
      });
  }
  const dupes = new Set(
    needs.filter((n) => n.reason === 'duplicate_signature').map((n) => n.signature),
  );
  const finalOps = ops.filter((o) => !dupes.has(o.signature));
  return Object.freeze({
    version: 1 as const,
    ats: schema.ats,
    ops: finalOps,
    needsYou: needs,
    skipped,
    complete: !needs.some((n) => n.required),
  });
}

/** A copy of the plan safe for traces and logs: no values at all, only shapes. */
export function redactPlan(plan: FillPlan) {
  return {
    version: plan.version,
    ats: plan.ats,
    complete: plan.complete,
    ops: plan.ops.map((o) => ({
      signature: o.signature,
      kind: o.kind,
      sensitivity: o.sensitivity,
      source: o.source,
      facts: o.factIds.length,
    })),
    needsYou: plan.needsYou.map((n) => ({
      signature: n.signature,
      required: n.required,
      reason: n.reason,
    })),
    skipped: plan.skipped.length,
  };
}
