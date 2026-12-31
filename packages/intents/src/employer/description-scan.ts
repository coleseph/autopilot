/**
 * Blocked asks written into the job text (T-968 D9): "send us your salary history". Only a sentence
 * that asks the reader for something counts, so "we offer health insurance", "a background check is
 * part of this role" and an equal-opportunity statement do not. A match never refuses the job: it
 * puts it in front of a person.
 */
import { evaluateQuestion } from './question-rules.js';

const VERBS =
  'send|include|attach|submit|email|tell|share|provide|state|list|disclose|give|add|enter|let us know|write';
/** The reader is told to give something: at the start of the sentence, or after `please`, `must`, … */
const ASKS = new RegExp(
  `^(${VERBS})\\b|\\b(please|must|should|to apply|kindly|and|then|also),? (${VERBS})\\b`,
  'i',
);
/** A promise not to ask, or the usual statement that these things do not matter. */
const DENIES =
  /\b(do not|don['’]t|never|no need to|without regard|regardless of|equal opportunity|discriminat\w*|not required to)\b/i;

export interface DescriptionAsk {
  readonly rule: string;
  /** The sentence as written, for the staff page. Never stored or logged. */
  readonly sentence: string;
}

/** One entry per blocked rule, with the first sentence that asks for it. */
export function descriptionAsks(text: string, places: readonly string[]): DescriptionAsk[] {
  const out = new Map<string, DescriptionAsk>();
  for (const line of text.split('\n'))
    for (const part of line.split(/(?<=[.!?])\s/)) {
      const sentence = part.replace(/^[-*•\s]+/, '').trim();
      if (sentence === '' || DENIES.test(sentence)) continue;
      if (!sentence.endsWith('?') && !ASKS.test(sentence)) continue;
      const r = evaluateQuestion({ text: sentence, intent: null, places });
      if (r.verdict !== 'block') continue;
      for (const rule of r.codes) if (!out.has(rule)) out.set(rule, { rule, sentence });
    }
  return [...out.values()];
}
