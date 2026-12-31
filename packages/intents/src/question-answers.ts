/**
 * T-956 ask once (docs/design/T-956.md section 5): which answers to a question with no intent may
 * be saved under its question key, and where a saved one may be used again.
 *
 * - Only a plain question is saved. A field mapped to an intent saves to `answers` instead. A
 *   field is risky, and never saved or reused by key, when any risky or S2/S3 intent's phrase
 *   matches its label (its `unless` vetoes and overrides do not clear it), or when the label holds
 *   a word that S3 or S2 questions use. The person then says which intent it is.
 * - Build condition 7: a closed control (single, multi, yes/no) and a short single-line text are
 *   used again at any employer. A long text is used again only at the employer it was given for,
 *   unless the person chose "use for every employer".
 * Pure: no I/O. The values these functions see are S2 and are never logged.
 */
import type { IntentDef } from './types.js';
import { normalizeQuestion } from './normalize.js';
import { CERTIFICATION_WORDS } from './certification-words.js';
import { TAXONOMY } from './taxonomy/index.js';

/**
 * True when a question's words read like a certification or a consent. Used where no intent was
 * matched: such a question is never treated as an ordinary one (T-1011: no press covers it).
 */
export function hasCertificationWords(label: string): boolean {
  return CERTIFICATION_WORDS.test(normalizeQuestion(label));
}

export const QUESTION_ANSWER_FAMILIES = [
  'text',
  'long_text',
  'single',
  'multi',
  'boolean',
] as const;
export type QuestionAnswerFamily = (typeof QUESTION_ANSWER_FAMILIES)[number];

/** A single-line answer up to this many characters counts as short (condition 7). */
export const SHORT_TEXT_MAX = 200;
/** The longest saved answer; a longer one is not saved. */
export const QUESTION_ANSWER_MAX = 10_000;

/**
 * Words an S2 or S3 question uses, and words of a certification or consent (cole's rule: certifying
 * always takes the person's own click, so such an answer is never saved or reused). A backstop for
 * labels no intent phrase catches: a hit makes the field risky. Matched on whole words of the
 * normalised label; a false refusal only means the person is asked again.
 */
const SENSITIVE_WORDS =
  /\b(gender|sex|sexual|orientation|pronouns?|race|racial|ethnic\w*|hispanic|latin[oax]|disab\w*|veterans?|military|criminal|convict\w*|felon\w*|arrest\w*|misdemeanou?r\w*|birth|born|age|dob|social security|ssn|passport|national id\w*|drivers? licen[cs]e|visa|sponsor\w*|citizen\w*|immigration|authori[sz]\w* to work|salary|compensation|pay|wage|pregnan\w*|religio\w*|marital|married|medical|health|union|background check)\b/;

function sensitive(def: IntentDef): boolean {
  return def.risk !== 'standard' || def.sensitivity === 'S2' || def.sensitivity === 'S3';
}

/** Risky or S2/S3 intents with any weight on this label: a phrase hit, vetoes ignored. */
export function sensitiveIntentsFor(
  label: string,
  taxonomy: readonly IntentDef[] = TAXONOMY,
): string[] {
  const text = normalizeQuestion(label);
  return taxonomy
    .filter((d) => sensitive(d) && d.lexicon.phrases.some((p) => new RegExp(p).test(text)))
    .map((d) => d.key);
}

export type QuestionAnswerVerdict =
  | { readonly kind: 'save' }
  | {
      readonly kind: 'refuse';
      readonly reason:
        'mapped_to_intent' | 'risky_question' | 'family_not_saved' | 'too_long' | 'empty';
    };

export interface QuestionAnswerCandidate {
  readonly label: string;
  readonly family: string;
  /** The intent the field is mapped to, or null for a plain question. */
  readonly intentKey: string | null;
  readonly value: string;
}

export function isQuestionAnswerFamily(f: string): f is QuestionAnswerFamily {
  return (QUESTION_ANSWER_FAMILIES as readonly string[]).includes(f);
}

/** May this answer be saved under its question key? Fails closed. */
export function questionAnswerVerdict(
  c: QuestionAnswerCandidate,
  taxonomy: readonly IntentDef[] = TAXONOMY,
): QuestionAnswerVerdict {
  if (c.intentKey !== null) return { kind: 'refuse', reason: 'mapped_to_intent' };
  if (!isQuestionAnswerFamily(c.family)) return { kind: 'refuse', reason: 'family_not_saved' };
  if (
    sensitiveIntentsFor(c.label, taxonomy).length > 0 ||
    SENSITIVE_WORDS.test(normalizeQuestion(c.label)) ||
    CERTIFICATION_WORDS.test(normalizeQuestion(c.label))
  ) {
    return { kind: 'refuse', reason: 'risky_question' };
  }
  if (c.value.trim() === '') return { kind: 'refuse', reason: 'empty' };
  if (c.value.length > QUESTION_ANSWER_MAX) return { kind: 'refuse', reason: 'too_long' };
  return { kind: 'save' };
}

/** Condition 7: may this answer be used again at any employer, or only where it was given? */
export function answerReach(
  family: QuestionAnswerFamily,
  value: string,
): 'every_employer' | 'same_employer' {
  if (family === 'single' || family === 'multi' || family === 'boolean') return 'every_employer';
  if (family === 'text' && value.length <= SHORT_TEXT_MAX && !/[\r\n]/.test(value)) {
    return 'every_employer';
  }
  return 'same_employer';
}

export interface SavedQuestionAnswer {
  readonly family: QuestionAnswerFamily;
  readonly value: string;
  /** The employer the answer was given for. */
  readonly companyId: string;
  /** The person chose "use for every employer" for this long answer. */
  readonly reuseEverywhere: boolean;
}

/** May a saved answer be used for the same question at `companyId`? */
export function mayReuseAt(saved: SavedQuestionAnswer, companyId: string): boolean {
  if (saved.companyId === companyId) return true;
  return answerReach(saved.family, saved.value) === 'every_employer' || saved.reuseEverywhere;
}
