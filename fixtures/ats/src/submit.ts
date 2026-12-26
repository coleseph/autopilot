import type { Dialect } from './controls.js';
import type {
  Challenge,
  FieldValue,
  Outcome,
  Submission,
  UploadedFile,
  Variant,
  Vendor,
} from './model.js';
import type { ParsedBody } from './multipart.js';
import type { SubmissionStore } from './store.js';
import { validateVariant, type Errors } from './validate.js';

export interface SubmitContext {
  store: SubmissionStore;
  vendor: Vendor;
  dialect: Dialect;
  variant: Variant;
  jobId: string;
  challenge: Challenge;
  body: ParsedBody;
}

export interface SubmitResult {
  submission: Submission;
  outcome: Outcome;
  /** Errors keyed by canonical field key (for re-rendering). */
  errors: Errors;
}

/**
 * Single place where a posted form becomes a recorded Submission. Order mirrors the real sites:
 * field validation first, then the challenge gate. The fixture never accepts a challenge answer, so
 * challenge variants can only ever end in `blocked_challenge`. The one exception is
 * `captcha-passive`: like a real invisible check that scored the visit well, it never asks
 * anything and the post goes through (T-954).
 */
export function processSubmission(ctx: SubmitContext): SubmitResult {
  const values: Record<string, FieldValue> = {};
  const files: Record<string, UploadedFile> = {};
  const canonicalValues: Record<string, FieldValue> = {};
  const canonicalFiles: Record<string, UploadedFile> = {};
  for (const f of ctx.variant.fields) {
    const name = ctx.dialect.nameOf(f);
    const v = ctx.body.fields[name];
    if (v !== undefined) {
      values[name] = v;
      canonicalValues[f.key] = v;
    }
    const file = ctx.body.files[name];
    if (file) {
      files[name] = file;
      canonicalFiles[f.key] = file;
    }
  }
  const errors = validateVariant(ctx.variant, { values: canonicalValues, files: canonicalFiles });
  const outcome: Outcome =
    Object.keys(errors).length > 0
      ? 'rejected_validation'
      : ctx.challenge === 'none' || ctx.challenge === 'captcha-passive'
        ? 'accepted'
        : 'blocked_challenge';
  const named: Errors = {};
  for (const f of ctx.variant.fields) {
    const e = errors[f.key];
    if (e) named[ctx.dialect.nameOf(f)] = e;
  }
  const submission = ctx.store.record({
    vendor: ctx.vendor,
    variantId: ctx.variant.id,
    jobId: ctx.jobId,
    challenge: ctx.challenge,
    outcome,
    values,
    files,
    errors: named,
  });
  return { submission, outcome, errors };
}
