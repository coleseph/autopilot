/**
 * Deterministic style features from a user's writing samples (T-209). Pure and cheap: no model call,
 * and the samples themselves are never part of the output (only counts and rates).
 */
export const STYLE_VERSION = 1;
export const MIN_RELIABLE_WORDS = 150;

export type Formality = 'casual' | 'neutral' | 'formal';

export interface StyleFeatures {
  version: number;
  sampleCount: number;
  wordCount: number;
  /** False when there are too few words for the rates to mean much. */
  reliable: boolean;
  avgSentenceWords: number;
  avgWordLength: number;
  /** Per 100 words. */
  contractionsPer100: number;
  firstPersonPer100: number;
  /** Per 100 sentences. */
  questionsPer100Sentences: number;
  exclamationsPer100Sentences: number;
  /** Share of non-empty lines that look like bullets. */
  bulletLineShare: number;
  usesEmDash: boolean;
  formality: Formality;
}

const round = (n: number, d = 2): number => Math.round(n * 10 ** d) / 10 ** d;
const WORD = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu;
const CONTRACTION = /\b\w+['’](?:t|s|re|ve|ll|d|m)\b/gi;
const FIRST_PERSON = /\b(?:i|i'm|i’m|i've|i’ve|i'll|i’ll|i'd|i’d|my|me|mine|myself)\b/gi;
const BULLET = /^\s*(?:[-*•–]|\d+[.)])\s+/;

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n{2,}/u)
    .map((s) => s.trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

export function extractStyleFeatures(samples: readonly string[]): StyleFeatures {
  const text = samples.join('\n\n');
  const words = text.match(WORD) ?? [];
  const wc = words.length;
  const sents = sentences(text);
  const lines = text.split('\n').filter((l) => l.trim() !== '');
  const per100 = (n: number): number => (wc === 0 ? 0 : round((n / wc) * 100));
  const perSent = (n: number): number => (sents.length === 0 ? 0 : round((n / sents.length) * 100));
  const contractions = per100((text.match(CONTRACTION) ?? []).length);
  const firstPerson = per100((text.match(FIRST_PERSON) ?? []).length);
  const avgSentence = sents.length === 0 ? 0 : round(wc / sents.length, 1);
  const avgWordLen = wc === 0 ? 0 : round(words.reduce((a, w) => a + w.length, 0) / wc, 1);
  let formality: Formality = 'neutral';
  if (contractions >= 2 || (avgSentence > 0 && avgSentence < 12)) formality = 'casual';
  else if (contractions < 0.5 && (avgSentence >= 18 || avgWordLen >= 6.5)) formality = 'formal';
  return {
    version: STYLE_VERSION,
    sampleCount: samples.length,
    wordCount: wc,
    reliable: wc >= MIN_RELIABLE_WORDS,
    avgSentenceWords: avgSentence,
    avgWordLength: avgWordLen,
    contractionsPer100: contractions,
    firstPersonPer100: firstPerson,
    questionsPer100Sentences: perSent((text.match(/\?/g) ?? []).length),
    exclamationsPer100Sentences: perSent((text.match(/!/g) ?? []).length),
    bulletLineShare:
      lines.length === 0 ? 0 : round(lines.filter((l) => BULLET.test(l)).length / lines.length),
    usesEmDash: /[—–]/.test(text),
    formality,
  };
}
