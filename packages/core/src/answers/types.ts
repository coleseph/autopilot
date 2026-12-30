/**
 * Answer preparation types (T-404, docs/design/T-404.md section 3). A Decision holds references
 * and rules, never values: S3 stays encrypted until the fill-plan builder reads the reference.
 * `AnswerType` mirrors packages/intents (core cannot import intents).
 */
import type { NeedsYouReason, Resolution } from '../profiles/resolve.js';

export type AnswerType =
  | 'text'
  | 'long_text'
  | 'yes_no'
  | 'single_select'
  | 'multi_select'
  | 'number'
  | 'money'
  | 'date'
  | 'url'
  | 'email'
  | 'phone'
  | 'file';

export type DeriveRule =
  | 'years_experience'
  | 'current_employer'
  | 'current_title'
  | 'currently_employed'
  | 'has_skill_experience';

export type ComposePolicy =
  | { readonly kind: 'never' }
  | { readonly kind: 'derive'; readonly rule: DeriveRule }
  | { readonly kind: 'text'; readonly context: 'facts' | 'facts_and_posting' };

/** A form field as the fill planner describes it (no values). */
export interface FieldShape {
  readonly signature: string;
  readonly type: AnswerType;
  readonly options?: readonly string[];
  readonly maxLength?: number;
  readonly required: boolean;
  /** Untrusted (S1 UF). */
  readonly questionText: string;
}

export interface LengthLimit {
  readonly maxChars: number;
  readonly targetChars: number;
  readonly maxWords?: number;
}

export type AnswerNeedsYouReason =
  | NeedsYouReason
  | 'per_company'
  | 'unknown_question'
  | 'not_composable'
  | 'option_unmapped'
  | 'compose_failed'
  | 'compose_timeout';

export type Decision =
  | { readonly kind: 'stored'; readonly resolution: Resolution }
  | { readonly kind: 'derive'; readonly rule: DeriveRule }
  | {
      readonly kind: 'compose_text';
      readonly context: 'facts' | 'facts_and_posting';
      readonly limit: LengthLimit;
    }
  | { readonly kind: 'skip_optional' }
  | { readonly kind: 'needs_you'; readonly reason: AnswerNeedsYouReason };

export type PreparedAnswer =
  | {
      readonly kind: 'ref';
      readonly ref: string;
      readonly source: 'account' | 'profile_override' | 'user_answer' | 'pack';
    }
  | {
      readonly kind: 'value';
      readonly value: string | readonly string[] | number | boolean;
      /** `user_answer`: text the person typed on the needs-you screen (S2, never S3). */
      readonly source: 'derived' | 'composed' | 'user_answer';
      readonly factIds: readonly string[];
    };

export class RiskyComposeError extends Error {
  constructor(intent: string) {
    super(`intent ${intent} may not be composed`);
    this.name = 'RiskyComposeError';
  }
}
