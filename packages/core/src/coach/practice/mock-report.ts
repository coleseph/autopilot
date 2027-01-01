/**
 * The report of a full practice interview (T-848 design D7). Made by code from the judgements once
 * the last answer is confirmed: two things to work on, each with a sentence of the person's own
 * words, a tip from the fixed library and a link to practise; and a few plain facts.
 *
 * Left out on purpose, so that nothing can fill them: the count of filler words, a total score, and
 * any sentence about voice, accent, looks, confidence or mood. No field for these exists below.
 */
import { readableAnswer } from './follow-up.js';
import {
  lengthScore,
  scoreJudgement,
  speechMetrics,
  WEIGHTS,
  type Judgement,
  type PracticeMode,
  type SpeechMetrics,
  type SpokenWord,
} from './rubric.js';
import { TIPS } from './tips.js';
import { wordCount } from './text.js';

export const REPORT_DIMENSIONS = ['structure', 'evidence', 'length'] as const;
export type ReportDimension = (typeof REPORT_DIMENSIONS)[number];

export interface MockAnswer {
  readonly questionKey: string;
  /** The confirmed text of the answer, with the answers to its follow-ups; the only text used. */
  readonly text: string;
  /** Word timings of a spoken answer; absent in writing. */
  readonly words?: readonly SpokenWord[];
  /** The model's judgement of the readable sentences, or null when none came. */
  readonly judgement: Judgement | null;
}

export interface WorkOn {
  readonly dimension: ReportDimension;
  /** Index of the main question whose answer lost the most on this dimension. */
  readonly turn: number;
  readonly questionKey: string;
  /** A sentence from the confirmed text that passed the screen, or null when none is usable. */
  readonly quote: string | null;
  readonly tip: string;
}

export interface MockReport {
  readonly answers: number;
  readonly workOn: readonly WorkOn[];
  /** Fewer than two dimensions lost anything; the two lowest questions are offered to practise. */
  readonly nothingStandsOut: boolean;
  readonly practiseKeys: readonly string[];
  readonly everythingElse: {
    /** Words a minute over the spoken answers; null in writing. A fact, never one of the two things. */
    readonly wordsPerMinute: number | null;
    readonly longestWords: number;
    readonly shortestWords: number;
    readonly clearStructure: { readonly clear: number; readonly of: number };
  };
}

interface Measured {
  readonly answer: MockAnswer;
  readonly readable: ReturnType<typeof readableAnswer>;
  readonly metrics: SpeechMetrics | null;
  readonly words: number;
  readonly structure: number | null;
  readonly specificity: number | null;
  readonly result: number | null;
  readonly length: number;
}

const NOT_JUDGED = { structure: null, specificity: null, result: null } as const;

/** The model's scores, or "not judged": none came, or a sentence was left out so nothing may count as missing (D9). */
function judgedScores(a: MockAnswer, readable: ReturnType<typeof readableAnswer>) {
  if (a.judgement === null || !readable.whole) return NOT_JUDGED;
  const j = scoreJudgement(readable.text, a.judgement);
  return { structure: j.star, specificity: j.specificity, result: j.result };
}

function measure(mode: PracticeMode, a: MockAnswer): Measured {
  const readable = readableAnswer(a.text);
  const metrics = mode === 'voice' ? speechMetrics(a.words ?? []) : null;
  const words = metrics ? metrics.words : wordCount(a.text);
  const length = lengthScore(mode, metrics?.speakingMs ?? 0, words);
  return { answer: a, readable, metrics, words, length, ...judgedScores(a, readable) };
}

const missing = (weight: number, score: number | null): number =>
  score === null ? 0 : (weight * (4 - score)) / 4;

/** What one answer loses on each of the three dimensions: the weight of T-602 times what is missing. */
function lossOf(mode: PracticeMode, m: Measured): Readonly<Record<ReportDimension, number>> {
  const w = WEIGHTS[mode];
  return {
    structure: missing(w.star, m.structure),
    evidence: missing(w.specificity, m.specificity) + missing(w.result, m.result),
    length: missing(w.length, m.length),
  };
}

const sentences = (text: string): string[] =>
  text
    .split(/(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter((s) => s !== '');

/** Code picks the sentence (D7): the last for a missing result, the first for a short or late start. */
function quoteFor(dimension: ReportDimension, m: Measured): string | null {
  const own = sentences(m.readable.text);
  if (own.length === 0) return null;
  const marked = m.answer.judgement?.specificityQuotes[0];
  if (dimension === 'length') return own[0] ?? null;
  if (dimension === 'evidence' && marked !== undefined) {
    const hit = own.find((s) => s.includes(marked));
    if (hit !== undefined) return hit;
  }
  return own[own.length - 1] ?? null;
}

const tipAt = (table: Readonly<Record<number, string>>, score: number, fallback: string): string =>
  table[score] ?? fallback;

function tipFor(dimension: ReportDimension, m: Measured): string {
  if (dimension === 'length') return tipAt(TIPS.length, m.length, TIPS.length[0] ?? '');
  if (dimension === 'structure') return tipAt(TIPS.star, m.structure ?? 0, TIPS.star[0] ?? '');
  if (m.result === 0) return TIPS.result[0] ?? '';
  return tipAt(TIPS.specificity, m.specificity ?? 1, TIPS.specificity[1] ?? '');
}

function everythingElse(measured: readonly Measured[]): MockReport['everythingElse'] {
  const spoken = measured.flatMap((m) => (m.metrics === null ? [] : [m.metrics]));
  const speaking = spoken.reduce((s, m) => s + m.speakingMs, 0);
  const total = spoken.reduce((s, m) => s + m.words, 0);
  const counts = measured.map((m) => m.words);
  const judged = measured.filter((m) => m.structure !== null);
  return {
    wordsPerMinute: speaking > 0 ? Math.round((total * 60_000) / speaking) : null,
    longestWords: Math.max(0, ...counts),
    shortestWords: counts.length === 0 ? 0 : Math.min(...counts),
    clearStructure: {
      clear: judged.filter((m) => (m.structure ?? 0) >= 3).length,
      of: judged.length,
    },
  };
}

export function mockReport(mode: PracticeMode, answers: readonly MockAnswer[]): MockReport {
  const measured = answers.filter((a) => a.text.trim() !== '').map((a) => measure(mode, a));
  const losses = measured.map((m) => lossOf(mode, m));
  const sums = REPORT_DIMENSIONS.map((d, i) => ({
    d,
    i,
    sum: losses.reduce((s, l) => s + l[d], 0),
  }));
  const top = sums
    .filter((s) => s.sum > 0)
    .sort((a, b) => b.sum - a.sum || a.i - b.i)
    .slice(0, 2);
  const workOn = top.map(({ d }): WorkOn => {
    const turn = losses.reduce((best, l, t) => (l[d] > (losses[best]?.[d] ?? -1) ? t : best), 0);
    const m = measured[turn] as Measured;
    return {
      dimension: d,
      turn,
      questionKey: m.answer.questionKey,
      quote: quoteFor(d, m),
      tip: tipFor(d, m),
    };
  });
  const totalLoss = losses.map((l) => l.structure + l.evidence + l.length);
  const hardest = measured
    .map((m, t) => ({ key: m.answer.questionKey, loss: totalLoss[t] ?? 0, t }))
    .sort((a, b) => b.loss - a.loss || a.t - b.t)
    .slice(0, 2)
    .map((h) => h.key);
  return {
    answers: measured.length,
    workOn,
    nothingStandsOut: top.length < 2,
    practiseKeys: hardest,
    everythingElse: everythingElse(measured),
  };
}
