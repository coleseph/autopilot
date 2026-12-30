/**
 * Question Intent Library types (T-205, doc 04 section 7). Rule, risk and sensitivity reuse the
 * T-202 resolver's vocabulary so the taxonomy can feed `resolveForProfile` directly.
 */
import type { IntentRule, RiskClass, Sensitivity } from '@autopilot/core';

export type { IntentRule, RiskClass, Sensitivity };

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

/**
 * global: one stored answer serves every application.
 * per_company: the true answer depends on the employer (prior employment, referrals), so a
 * stored answer is never reused and the question always goes to needs-you.
 */
export type Reuse = 'global' | 'per_company';

export interface IntentLexicon {
  /** Regex sources matched against normalized text (lowercase, a-z0-9 and single spaces). */
  readonly phrases: readonly string[];
  /** Regex sources that veto a phrase hit for this intent. */
  readonly unless?: readonly string[];
  /** Intents this one wins over when both hit (a combined question that names both). */
  readonly overrides?: readonly string[];
}

export interface IntentDef {
  readonly key: string;
  readonly label: string;
  readonly risk: RiskClass;
  readonly sensitivity: Sensitivity;
  readonly answerType: AnswerType;
  readonly rule: IntentRule;
  readonly reuse: Reuse;
  readonly exemplars: readonly string[];
  readonly lexicon: IntentLexicon;
  /**
   * The person certifies something about this application as a whole (T-955 D11). A form that requires
   * such a field is never covered by a send approval: it always takes one click.
   */
  readonly certifies?: 'application';
}

export type MatchMethod = 'lexicon' | 'embedding' | 'model';

export type IntentMatch =
  | {
      readonly kind: 'matched';
      readonly intent: string;
      readonly confidence: number;
      readonly method: MatchMethod;
    }
  | { readonly kind: 'unknown'; readonly reason: UnknownReason };

export type UnknownReason =
  | 'empty'
  | 'ambiguous_lexicon'
  | 'below_threshold'
  | 'model_unknown'
  | 'model_risky_refused'
  | 'model_error'
  | 'no_model';
