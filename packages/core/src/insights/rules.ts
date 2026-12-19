/**
 * Recommendation rules (T-507). Deterministic: the same facts always give the same advice. A rule
 * speaks only when both groups it compares have at least MIN_SAMPLE resolved applications and the
 * posterior probability that one group beats the other reaches MIN_CONFIDENCE. A recommendation
 * carries the numbers it rests on, and an `action` the user can apply with one click; nothing is
 * ever applied automatically.
 */
import { BAND_FLOOR, isPositive, resolved, type OutcomeFact } from './facts.js';
import { probBetter, rateOf, type Rate } from './stats.js';

/** Fewest resolved applications in each compared group (AC 1). */
export const MIN_SAMPLE = 20;
/** Posterior probability that the better group really is better. */
export const MIN_CONFIDENCE = 0.9;

export interface GroupEvidence extends Rate {
  readonly label: string;
}

export type RecommendationAction =
  | { readonly kind: 'set_min_fit'; readonly value: number }
  | { readonly kind: 'attach_cover_letter' }
  | { readonly kind: 'apply_early'; readonly maxPostingAgeDays: number };

export interface Recommendation {
  readonly ruleKey: 'raise_fit_threshold' | 'cover_letter' | 'apply_early';
  readonly better: GroupEvidence;
  readonly worse: GroupEvidence;
  /** P(better > worse), 0..1. */
  readonly confidence: number;
  readonly action: RecommendationAction;
}

function evidence(label: string, facts: readonly OutcomeFact[]): GroupEvidence {
  return { label, ...rateOf(facts.filter(isPositive).length, facts.length) };
}

interface Split {
  readonly label: string;
  readonly yes: readonly OutcomeFact[];
  readonly no: readonly OutcomeFact[];
  readonly yesLabel: string;
  readonly noLabel: string;
}

/** Compares a group against its complement; null when either side is too small. */
function compare(
  s: Split,
  ruleKey: Recommendation['ruleKey'],
  action: RecommendationAction,
): Recommendation | null {
  if (s.yes.length < MIN_SAMPLE || s.no.length < MIN_SAMPLE) return null;
  const yes = evidence(s.yesLabel, s.yes);
  const no = evidence(s.noLabel, s.no);
  const confidence = probBetter(yes, no);
  if (confidence < MIN_CONFIDENCE) return null;
  return { ruleKey, better: yes, worse: no, confidence, action };
}

const CUTS = [60, 70, 80] as const;

function fitRule(facts: readonly OutcomeFact[]): Recommendation | null {
  const scored = facts.filter((f) => BAND_FLOOR[f.fitBand] !== null);
  const floor = (f: OutcomeFact): number => BAND_FLOOR[f.fitBand] ?? 0;
  let best: Recommendation | null = null;
  for (const cut of CUTS) {
    const rec = compare(
      {
        label: `fit ${cut}`,
        yes: scored.filter((f) => floor(f) >= cut),
        no: scored.filter((f) => floor(f) < cut),
        yesLabel: `fit ${cut}+`,
        noLabel: `fit below ${cut}`,
      },
      'raise_fit_threshold',
      { kind: 'set_min_fit', value: cut },
    );
    if (rec !== null && (best === null || rec.confidence > best.confidence)) best = rec;
  }
  return best;
}

function coverLetterRule(facts: readonly OutcomeFact[]): Recommendation | null {
  const known = facts.filter((f) => f.coverLetter !== null);
  return compare(
    {
      label: 'cover letter',
      yes: known.filter((f) => f.coverLetter === true),
      no: known.filter((f) => f.coverLetter === false),
      yesLabel: 'with a cover letter',
      noLabel: 'without a cover letter',
    },
    'cover_letter',
    { kind: 'attach_cover_letter' },
  );
}

export const EARLY_DAYS = 3;

function earlyRule(facts: readonly OutcomeFact[]): Recommendation | null {
  const known = facts.filter((f) => f.postingAgeDays !== null);
  return compare(
    {
      label: 'early',
      yes: known.filter((f) => (f.postingAgeDays ?? 0) <= EARLY_DAYS),
      no: known.filter((f) => (f.postingAgeDays ?? 0) > EARLY_DAYS),
      yesLabel: `applied within ${EARLY_DAYS} days of posting`,
      noLabel: `applied after ${EARLY_DAYS} days`,
    },
    'apply_early',
    { kind: 'apply_early', maxPostingAgeDays: EARLY_DAYS },
  );
}

export function recommend(all: readonly OutcomeFact[]): Recommendation[] {
  const facts = resolved(all);
  return [fitRule(facts), coverLetterRule(facts), earlyRule(facts)].filter(
    (r): r is Recommendation => r !== null,
  );
}

/** The gate the UI uses: a recommendation is shown only when it meets the minimum on both sides. */
export const showable = (r: Recommendation): boolean =>
  r.better.n >= MIN_SAMPLE && r.worse.n >= MIN_SAMPLE && r.confidence >= MIN_CONFIDENCE;
