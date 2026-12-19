/**
 * Answer policy for a matched intent (T-205 AC 2 and 3). Wraps the T-202 resolver so the
 * taxonomy's risk class, rule and reuse decide every resolution: risky intents resolve only to
 * stored, user-confirmed answers; per-company intents are always asked; unknown questions and
 * unanswerable intents become needs-you items.
 */
import {
  resolveForProfile,
  type IntentInfo,
  type ResolverInput,
  type Resolution,
} from '@autopilot/core';
import type { MatchResult } from './matcher.js';
import type { IntentDef } from './types.js';

export type IntentResolution = Resolution | { kind: 'needs_you'; reason: 'per_company' };

export function resolverIntent(def: IntentDef): IntentInfo {
  return { key: def.key, rule: def.rule, risk: def.risk, sensitivity: def.sensitivity };
}

export function resolveIntentAnswer(
  def: IntentDef,
  input: Omit<ResolverInput, 'intent'>,
): IntentResolution {
  if (def.reuse === 'per_company') return { kind: 'needs_you', reason: 'per_company' };
  return resolveForProfile({ ...input, intent: resolverIntent(def) });
}

export type NeedsYouKind = 'unknown_question' | 'answer_needed';

/** Columns for a needs_you_items row (T-410 owns the insert, inside the application's workflow). */
export interface NeedsYouDraft {
  readonly applicationId: string;
  readonly kind: NeedsYouKind;
  readonly reason: string;
  readonly questionText: string;
  readonly context: {
    readonly ats: string;
    readonly intent: string | null;
    readonly method: string | null;
  };
}

export interface QuestionSite {
  readonly applicationId: string;
  readonly ats: string;
  readonly questionText: string;
}

/** AC 3: every unknown question produces a needs-you item. */
export function needsYouForMatch(site: QuestionSite, match: MatchResult): NeedsYouDraft | null {
  if (match.kind === 'matched') return null;
  return {
    applicationId: site.applicationId,
    kind: 'unknown_question',
    reason: match.reason,
    questionText: site.questionText.slice(0, 2_000),
    context: { ats: site.ats, intent: null, method: null },
  };
}

/** A matched intent whose resolution still needs the user (missing, risky unconfirmed, per company). */
export function needsYouForResolution(
  site: QuestionSite,
  match: MatchResult & { kind: 'matched' },
  resolution: IntentResolution,
): NeedsYouDraft | null {
  if (resolution.kind !== 'needs_you') return null;
  return {
    applicationId: site.applicationId,
    kind: 'answer_needed',
    reason: resolution.reason,
    questionText: site.questionText.slice(0, 2_000),
    context: { ats: site.ats, intent: match.intent, method: match.method },
  };
}
