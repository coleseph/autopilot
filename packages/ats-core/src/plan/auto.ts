/**
 * autoPreflight (T-409 section 4): is this plan safe to run with nobody watching? Pure.
 *
 * Every rule is checked and every failing reason is returned, so the user sees all of them.
 * On success it also returns the plan the runner may execute: optional fields whose mapping
 * is only `suggested` are dropped (Auto leaves them blank rather than guess); nothing else
 * changes. Anything that fails sends the application to One-tap through needs-you.
 */
import type { FormSchema } from '../form/schema.js';
import type { FillContext, FillOp, FillPlan, MappingTrust } from './types.js';

export const AUTO_MAX_FILE_BYTES = 10 * 1024 * 1024;

export const AUTO_BLOCKS = [
  'needs_you_items',
  'untrusted_required',
  's3_not_exact',
  'composed_needs_review',
  'file_missing',
  'unsupported_field',
  'schema_unverified',
] as const;
export type AutoBlock = (typeof AUTO_BLOCKS)[number];

export interface AutoSettings {
  /** user_settings.auto_use_drafted_answers (T-404 section 8). Off by default. */
  readonly useDraftedAnswers: boolean;
  /**
   * True when a past One-tap run on this board confirmed the cached DOM schema
   * (T-409 section 13). An API schema never needs it.
   */
  readonly schemaConfirmed: boolean;
}

export type AutoPreflight =
  | { readonly ok: true; readonly plan: FillPlan }
  | { readonly ok: false; readonly reasons: readonly AutoBlock[] };

const TRUSTED: ReadonlySet<MappingTrust> = new Set(['exact', 'trusted']);

export function autoPreflight(
  schema: FormSchema,
  ctx: FillContext,
  plan: FillPlan,
  settings: AutoSettings,
): AutoPreflight {
  const reasons = new Set<AutoBlock>();
  const fields = new Map(schema.fields.map((f) => [f.signature, f]));

  if (!plan.complete || plan.needsYou.length > 0) reasons.add('needs_you_items');
  if (schema.fields.some((f) => f.family === 'unsupported' || f.locator?.duplicate === true)) {
    reasons.add('unsupported_field');
  }
  if (schema.source !== 'api' && !settings.schemaConfirmed) reasons.add('schema_unverified');

  const kept: FillOp[] = [];
  for (const op of plan.ops) {
    const field = fields.get(op.signature);
    // The plan names a field the schema does not have: never run it.
    if (field === undefined) {
      reasons.add('needs_you_items');
      continue;
    }
    const trust: MappingTrust = ctx.answers.get(op.signature)?.trust ?? 'suggested';
    if (op.sensitivity === 'S3' && trust !== 'exact') {
      reasons.add('s3_not_exact');
      continue;
    }
    if (!TRUSTED.has(trust)) {
      if (field.required) reasons.add('untrusted_required');
      continue; // optional and only suggested: dropped, not filled
    }
    if (op.source === 'composed' && !settings.useDraftedAnswers)
      reasons.add('composed_needs_review');
    if (op.kind === 'attach' && (op.file.size <= 0 || op.file.size > AUTO_MAX_FILE_BYTES)) {
      reasons.add('file_missing');
    }
    kept.push(op);
  }

  if (reasons.size > 0) {
    return { ok: false, reasons: AUTO_BLOCKS.filter((r) => reasons.has(r)) };
  }
  const dropped = plan.ops
    .filter((op) => !kept.includes(op))
    .map((op) => ({ signature: op.signature, reason: 'auto_unconfirmed_mapping' }));
  return { ok: true, plan: { ...plan, ops: kept, skipped: [...plan.skipped, ...dropped] } };
}
/**
 * The form facts the lane policy reads at the click, from the same plan the runner holds
 * (T-409 section 7): required fields with no answer, and required fields whose mapping is
 * neither exact nor trusted.
 */
export function laneFormFacts(
  schema: FormSchema,
  ctx: FillContext,
  plan: FillPlan,
): {
  readonly unknownRequiredFields: number;
  readonly untrustedRequiredFields: number;
  readonly minRequiredConfidence: null;
} {
  const required = new Set(schema.fields.filter((f) => f.required).map((f) => f.signature));
  const unknown = plan.needsYou.filter((n) => n.required).length;
  const untrusted = plan.ops.filter(
    (op) =>
      required.has(op.signature) &&
      !TRUSTED.has(ctx.answers.get(op.signature)?.trust ?? 'suggested'),
  ).length;
  // Confidence is a property of the cached mapping, which the plan no longer carries; trust
  // already encodes the 0.95 rule (mappingTrust), so no separate figure is claimed here.
  return {
    unknownRequiredFields: unknown,
    untrustedRequiredFields: untrusted,
    minRequiredConfidence: null,
  };
}
