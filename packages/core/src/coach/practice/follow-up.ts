/**
 * The follow-up of a full practice interview (T-848 design D3 and D9). The follow-up is picked, not
 * written: a fixed line for each kind, with a short quote of the person's own words in it. It is
 * never improper, never wrong about what was said, and costs no second model call.
 *
 * `readableAnswer` keeps only the sentences that the screen of T-846 passes, by sentence. The model
 * gets only those, and every quote comes from them. Nothing here stores, logs or counts that a
 * sentence was left out.
 */
import { screenStartText } from '../../start/screen.js';
import type { QuestionKind } from '../questions.js';
import type { Judgement, Quoted } from './rubric.js';
import { quoteIsVerified, wordCount } from './text.js';

export interface ReadableAnswer {
  /** The sentences that passed, in order, joined as they were. */
  readonly text: string;
  /**
   * True when every sentence passed. Used at once to decide whether a missing part may count against
   * the answer; never stored, logged or counted.
   */
  readonly whole: boolean;
}

/** Splits at the end of a sentence; an answer with no stop mark is one sentence. */
function sentencesOf(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

export function readableAnswer(text: string): ReadableAnswer {
  const all = sentencesOf(text);
  const kept = all.filter((s) => screenStartText(s).result === 'clean');
  return { text: kept.join(' '), whole: kept.length === all.length };
}

export const FOLLOW_UP_KINDS = [
  'result',
  'own_part',
  'example',
  'measure',
  'again',
  'hardest',
  'reason',
] as const;
export type FollowUpKind = (typeof FOLLOW_UP_KINDS)[number];

/** The plain wording of each kind and a simpler one, used when the person asks again. */
export const FOLLOW_UP_WORDS: Readonly<
  Record<FollowUpKind, { readonly plain: string; readonly simple: string }>
> = {
  result: { plain: 'What came of it?', simple: 'How did it end?' },
  own_part: {
    plain: 'What part of that did you do yourself?',
    simple: 'What did you do yourself?',
  },
  example: { plain: 'Can you give me one example?', simple: 'Can you tell me one time?' },
  measure: { plain: 'How could you tell?', simple: 'How did you know it worked?' },
  again: {
    plain: 'What would you do differently today?',
    simple: 'What would you change now?',
  },
  hardest: {
    plain: 'What was the hardest part of that?',
    simple: 'What was hard about it?',
  },
  reason: { plain: 'What makes you say that?', simple: 'Why do you say that?' },
};

export const MAX_USES_PER_KIND = 2;
export const QUOTE_WORDS = { min: 3, max: 16 } as const;

export type MockNextStep =
  | { readonly step: 'follow_up'; readonly kind: FollowUpKind; readonly quote: string }
  | { readonly step: 'back' }
  | { readonly step: 'next' };

/** The quote cut at the first clause mark, when it is too long; null when no usable part is left. */
function cutQuote(raw: string): string | null {
  const one = raw.trim().replace(/\s+/gu, ' ');
  const words = wordCount(one);
  if (words >= QUOTE_WORDS.min && words <= QUOTE_WORDS.max) return one;
  if (words < QUOTE_WORDS.min) return null;
  const clause = one.split(/[,;:]\s*/u)[0] ?? '';
  const n = wordCount(clause);
  return n >= QUOTE_WORDS.min && n <= QUOTE_WORDS.max ? clause : null;
}

/** The first candidate that is in the answer, of a usable length and clean by the screen. */
function usableQuote(answer: string, candidates: readonly string[]): string | null {
  for (const raw of candidates) {
    const cut = cutQuote(raw);
    if (cut === null || !quoteIsVerified(answer, cut)) continue;
    if (screenStartText(cut).result === 'clean') return cut;
  }
  return null;
}

const quoteOf = (q: Quoted): readonly string[] => (q.present ? [q.quote] : []);

interface Want {
  readonly kind: FollowUpKind;
  readonly quotes: readonly string[];
}

/** What a story (a behavioral question) can be missing: a result, an own part, a measure. */
function storyWants(j: Judgement, action: readonly string[], result: readonly string[]): Want[] {
  const out: Want[] = [];
  if (action.length > 0 && result.length === 0) out.push({ kind: 'result', quotes: action });
  if (result.length > 0 && action.length === 0) out.push({ kind: 'own_part', quotes: result });
  if (result.length > 0 && !j.measurableResult.present)
    out.push({ kind: 'measure', quotes: result });
  return out;
}

/** The kinds the answer calls for, most useful first, each with the quotes that could carry it. */
function wanted(j: Judgement, questionKind: QuestionKind): readonly Want[] {
  const action = quoteOf(j.star.action);
  const result = quoteOf(j.star.result);
  const anyQuote = [...action, ...result, ...j.specificityQuotes];
  if (questionKind === 'motivation') {
    const general = j.specificity === 'vague' || j.specificity === 'some';
    return general
      ? [{ kind: 'reason', quotes: [...j.specificityQuotes, ...anyQuote] }]
      : [{ kind: 'again', quotes: anyQuote }];
  }
  const story = questionKind === 'behavioral' ? storyWants(j, action, result) : [];
  const example: Want[] = j.specificity === 'vague' ? [{ kind: 'example', quotes: anyQuote }] : [];
  // The table's order: result or own part, then example, then measure, then the closing two.
  const rank = (w: Want): number => FOLLOW_UP_KINDS.indexOf(w.kind);
  return [
    ...[...story, ...example].sort((x, y) => rank(x) - rank(y)),
    { kind: 'again', quotes: anyQuote },
    { kind: 'hardest', quotes: anyQuote },
  ];
}

/**
 * The first line that fits (D3). `used` lists the follow-ups already asked in this interview, in
 * order. A kind is used at most twice and never twice in a row; `again` gives way to `hardest`
 * once it was used. An answer that does not answer the question gets the main question once more
 * in simpler words, and one that cannot be judged or has no usable quote moves on.
 */
export function nextFollowUp(input: {
  readonly judgement: Judgement | null;
  readonly answer: string;
  readonly questionKind: QuestionKind;
  readonly used: readonly FollowUpKind[];
}): MockNextStep {
  const j = input.judgement;
  if (j === null) return { step: 'next' };
  if (j.relevance === 'off_topic') return { step: 'back' };
  const last = input.used[input.used.length - 1];
  for (const w of wanted(j, input.questionKind)) {
    const count = input.used.filter((k) => k === w.kind).length;
    if (count >= MAX_USES_PER_KIND || w.kind === last) continue;
    if (w.kind === 'again' && input.used.includes('again')) continue;
    const quote = usableQuote(input.answer, w.quotes);
    if (quote !== null) return { step: 'follow_up', kind: w.kind, quote };
  }
  return { step: 'next' };
}

/** The line the person sees and hears: their own words in quotation marks, then the fixed question. */
export function followUpText(kind: FollowUpKind, quote: string, simple = false): string {
  const w = FOLLOW_UP_WORDS[kind];
  return `You said: "${quote}". ${simple ? w.simple : w.plain}`;
}
