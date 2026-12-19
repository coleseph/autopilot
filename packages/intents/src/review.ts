/**
 * Exemplar review queue and promotion policy (T-205 S1, AB-16). A user-assigned question text
 * becomes a global exemplar only after a human review, or for standard intents once at least
 * PROMOTION_K distinct established accounts made the same assignment. Risky intents are never
 * promoted automatically, and no candidate that looks like personal data is ever promoted.
 */
import type { createLexicon } from './lexicon.js';
import type { IntentDef } from './types.js';

export const PROMOTION_K = 5;
export const ESTABLISHED_AFTER_DAYS = 14;
export const ESTABLISHED_MIN_OBSERVATIONS = 10;

export interface ExemplarCandidate {
  readonly intent: string;
  readonly normalizedText: string;
  readonly establishedAccounts: number;
  /** Set when a reviewer approved this exact candidate. */
  readonly reviewedBy: string | null;
}

export type PromotionDecision =
  | { readonly promote: true; readonly via: 'review' | 'consensus' }
  | { readonly promote: false; readonly reason: RejectReason };

export type RejectReason =
  | 'unknown_intent'
  | 'bad_text'
  | 'looks_personal'
  | 'lexicon_conflict'
  | 'risky_needs_review'
  | 'not_enough_accounts';

// Long digit runs (phone numbers, ids) or address-like fragments never become global text.
const PERSONAL = /\d{5,}|\b\d+( [a-z]+)? (st|street|ave|avenue|rd|road|blvd|ln|lane|dr|drive)\b/;

export function decidePromotion(
  c: ExemplarCandidate,
  taxonomy: readonly IntentDef[],
  lexicon: ReturnType<typeof createLexicon>,
): PromotionDecision {
  const def = taxonomy.find((d) => d.key === c.intent);
  if (!def) return { promote: false, reason: 'unknown_intent' };
  const text = c.normalizedText;
  if (text.length < 3 || text.length > 300 || !/^[a-z0-9 ]+$/.test(text)) {
    return { promote: false, reason: 'bad_text' };
  }
  if (PERSONAL.test(text)) return { promote: false, reason: 'looks_personal' };
  // Users disagreeing with the lexicon is a signal for a reviewer, not a new exemplar.
  const lex = lexicon.match(text);
  if (lex.kind === 'hit' && lex.intent !== c.intent)
    return { promote: false, reason: 'lexicon_conflict' };
  if (c.reviewedBy !== null) return { promote: true, via: 'review' };
  if (def.risk === 'risky') return { promote: false, reason: 'risky_needs_review' };
  if (c.establishedAccounts >= PROMOTION_K) return { promote: true, via: 'consensus' };
  return { promote: false, reason: 'not_enough_accounts' };
}
