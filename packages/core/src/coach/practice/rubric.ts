/**
 * Practice answer rubric (T-602 design §5). Pure and versioned. Code measures length, pace and
 * fillers; one model call supplies categorical judgements with quotes, and every quote is checked
 * as a substring of the transcript. Code turns the verified judgements into 0 to 4 scores and a
 * weighted 0 to 100 overall. The same transcript and the same judgements always give the same
 * result (AC 2). The model returns no prose that reaches the user.
 */
import { countFillers, type FillerCounts } from './fillers.js';
import { normalizeText, quoteIsVerified, tokens, wordCount } from './text.js';

export const RUBRIC_VERSION = 1;
/** Bumped with the scorePracticeAnswer prompt; part of the score cache key. */
export const SCORE_PROMPT_VERSION = 1;

export type PracticeMode = 'voice' | 'text';
export const STAR_KEYS = ['situation', 'task', 'action', 'result'] as const;
export type StarKey = (typeof STAR_KEYS)[number];
export const SPECIFICITY_LEVELS = ['vague', 'some', 'specific', 'very_specific'] as const;
export type Specificity = (typeof SPECIFICITY_LEVELS)[number];
export const RELEVANCE_LEVELS = ['off_topic', 'partial', 'on_topic'] as const;
export type Relevance = (typeof RELEVANCE_LEVELS)[number];

export interface Quoted {
  readonly present: boolean;
  readonly quote: string;
}
/** What the model returns (checked by the gateway route's schema); nothing here is trusted yet. */
export interface Judgement {
  readonly star: Readonly<Record<StarKey, Quoted>>;
  readonly specificity: Specificity;
  readonly specificityQuotes: readonly string[];
  readonly measurableResult: Quoted;
  readonly relevance: Relevance;
}

export interface SpokenWord {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly kind: 'word' | 'punct';
}

export const DIMENSIONS = [
  'star',
  'specificity',
  'result',
  'relevance',
  'length',
  'pace',
  'fillers',
] as const;
export type Dimension = (typeof DIMENSIONS)[number];

/** Weights per mode; each sums to 100. Text mode moves pace and fillers onto length. */
export const WEIGHTS: Readonly<Record<PracticeMode, Readonly<Record<Dimension, number>>>> = {
  voice: { star: 30, specificity: 20, result: 15, relevance: 15, length: 10, pace: 5, fillers: 5 },
  text: { star: 30, specificity: 20, result: 15, relevance: 15, length: 20, pace: 0, fillers: 0 },
};

/** Outcome words that make a result "measurable" without a digit. */
export const OUTCOME_WORDS = [
  'doubled',
  'tripled',
  'halved',
  'increased',
  'reduced',
  'decreased',
  'cut',
  'saved',
  'grew',
  'improved',
  'faster',
  'slower',
  'percent',
  'revenue',
  'users',
  'customers',
  'hours',
  'minutes',
  'days',
  'weeks',
  'dollars',
] as const;

export interface SpeechMetrics {
  readonly speakingMs: number;
  readonly words: number;
  readonly wpm: number;
  readonly fillers: FillerCounts;
  readonly fillerTotal: number;
}

/** Speaking time from word times: first word start to last word end. */
export function speechMetrics(words: readonly SpokenWord[]): SpeechMetrics {
  const spoken = words.filter((w) => w.kind === 'word');
  const text = spoken.map((w) => w.text).join(' ');
  const first = spoken[0];
  const last = spoken[spoken.length - 1];
  const speakingMs = first && last ? Math.max(0, last.endMs - first.startMs) : 0;
  const n = spoken.length;
  const { counts, total } = countFillers(text);
  return {
    speakingMs,
    words: n,
    wpm: speakingMs > 0 ? Math.round((n * 60_000) / speakingMs) : 0,
    fillers: counts,
    fillerTotal: total,
  };
}

/** Length band: 4 in 60 to 150 s (150 to 375 words), 2 within 30 s (75 words) of it, else 0. */
export function lengthScore(mode: PracticeMode, speakingMs: number, words: number): 0 | 2 | 4 {
  if (mode === 'voice') {
    const s = speakingMs / 1000;
    if (s >= 60 && s <= 150) return 4;
    return s >= 30 && s <= 180 ? 2 : 0;
  }
  if (words >= 150 && words <= 375) return 4;
  return words >= 75 && words <= 450 ? 2 : 0;
}

/** Pace band in words per speaking minute: 4 in 120 to 170, 2 in 100 to 190, else 0. */
export function paceScore(wpm: number): 0 | 2 | 4 {
  if (wpm >= 120 && wpm <= 170) return 4;
  return wpm >= 100 && wpm <= 190 ? 2 : 0;
}

/** Fillers per 100 words: under 2 is 4, under 4 is 3, under 6 is 2, under 9 is 1, else 0. */
export function fillerScore(total: number, words: number): 0 | 1 | 2 | 3 | 4 {
  if (words === 0) return 0;
  const per100 = (total * 100) / words;
  if (per100 < 2) return 4;
  if (per100 < 4) return 3;
  if (per100 < 6) return 2;
  return per100 < 9 ? 1 : 0;
}

const SPECIFICITY_BASE: Readonly<Record<Specificity, number>> = {
  vague: 1,
  some: 2,
  specific: 3,
  very_specific: 4,
};

export interface ModelScores {
  readonly star: number;
  readonly specificity: number;
  readonly result: number;
  readonly relevance: number;
  /** Quotes that passed the substring check, shown as "what worked". */
  readonly verified: readonly {
    readonly part: StarKey | 'result_measure';
    readonly quote: string;
  }[];
}

/** Turns one model judgement into scores; unverifiable quotes earn nothing. */
export function scoreJudgement(transcript: string, j: Judgement): ModelScores {
  const verified: { part: StarKey | 'result_measure'; quote: string }[] = [];
  let star = 0;
  for (const k of STAR_KEYS) {
    const p = j.star[k];
    if (p.present && quoteIsVerified(transcript, p.quote)) {
      star += 1;
      verified.push({ part: k, quote: p.quote });
    }
  }
  const quotes = j.specificityQuotes.slice(0, 3);
  const bad = quotes.filter((q) => !quoteIsVerified(transcript, q)).length;
  const specificity = Math.max(1, SPECIFICITY_BASE[j.specificity] - bad);
  const m = j.measurableResult;
  const mt = tokens(m.quote);
  const measurable =
    m.present &&
    quoteIsVerified(transcript, m.quote) &&
    (/\d/.test(m.quote) || mt.some((w) => (OUTCOME_WORDS as readonly string[]).includes(w)));
  if (measurable) verified.push({ part: 'result_measure', quote: m.quote });
  const relevance = j.relevance === 'on_topic' ? 4 : j.relevance === 'partial' ? 2 : 0;
  return { star, specificity, result: measurable ? 4 : 0, relevance, verified };
}

export type DimensionScores = Readonly<Record<Dimension, number | null>>;

export interface PracticeScore {
  readonly rubricVersion: number;
  readonly mode: PracticeMode;
  readonly dimensions: DimensionScores;
  /** 0 to 100, weighted over the dimensions that were scored. */
  readonly overall: number;
  readonly metrics: SpeechMetrics | null;
  readonly verified: ModelScores['verified'];
  readonly modelScored: boolean;
}

export interface ScoreInput {
  readonly mode: PracticeMode;
  readonly transcript: string;
  /** Word timings from speech to text; required in voice mode. */
  readonly words?: readonly SpokenWord[];
  /**
   * Voice metrics computed when the transcript was made (the worker keeps numbers, not word
   * timings, between the transcribe and score steps). Wins over `words` when both are given.
   */
  readonly metrics?: SpeechMetrics;
  /** The model's judgement, or null when it was unavailable (model dimensions are "not scored"). */
  readonly judgement: Judgement | null;
}

export function scorePractice(input: ScoreInput): PracticeScore {
  const { mode, transcript } = input;
  const metrics = mode === 'voice' ? (input.metrics ?? speechMetrics(input.words ?? [])) : null;
  const words = metrics ? metrics.words : wordCount(transcript);
  const model = input.judgement ? scoreJudgement(transcript, input.judgement) : null;
  const dimensions: Record<Dimension, number | null> = {
    star: model?.star ?? null,
    specificity: model?.specificity ?? null,
    result: model?.result ?? null,
    relevance: model?.relevance ?? null,
    length: lengthScore(mode, metrics?.speakingMs ?? 0, words),
    pace: metrics ? paceScore(metrics.wpm) : null,
    fillers: metrics ? fillerScore(metrics.fillerTotal, metrics.words) : null,
  };
  const w = WEIGHTS[mode];
  let got = 0;
  let max = 0;
  for (const d of DIMENSIONS) {
    const s = dimensions[d];
    if (s === null || w[d] === 0) continue;
    got += w[d] * (s / 4);
    max += w[d];
  }
  return {
    rubricVersion: RUBRIC_VERSION,
    mode,
    dimensions,
    overall: max === 0 ? 0 : Math.round((got / max) * 100),
    metrics,
    verified: model?.verified ?? [],
    modelScored: model !== null,
  };
}

/**
 * The material the score cache key is hashed from (the worker takes sha256 of this string). The
 * cache is the user's own sessions under RLS, never a shared table (design §5).
 */
export function scoreKeyMaterial(questionKey: string, transcript: string): string {
  return [RUBRIC_VERSION, SCORE_PROMPT_VERSION, questionKey, normalizeText(transcript)].join('|');
}
