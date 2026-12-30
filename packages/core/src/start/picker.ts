/**
 * The question picker (T-864, docs/design/T-864.md section 3). Given counts, choose at most two
 * questions, or one widening, or nothing. Pure and deterministic: the same counts give the same
 * answer whatever the key order of `undecided`.
 */
import {
  COUNT_STOP,
  DEPEND_FACTS,
  QUESTION_FACTS,
  WIDENING_KINDS,
  stopCount as stop,
  type DependFact,
  type FactSet,
  type QuestionFact,
  type StartCounts,
  type StartState,
  type Widening,
} from '@autopilot/contracts';

export type Next =
  | { readonly ask: readonly QuestionFact[] }
  | { readonly widen: Widening }
  | { readonly nothing: true };

/** Fewer than this many roles that fit or depend: no question, only a widening. */
export const FEW = 20;
/** Pay is worth asking only when more than this many roles fit. */
export const PAY_ASK_ABOVE = 200;

const order = (f: DependFact) => DEPEND_FACTS.indexOf(f);

function n(counts: StartCounts, set: FactSet): number {
  return counts.undecided[set] ?? 0;
}

function pairKey(a: DependFact, b: DependFact): FactSet {
  return order(a) < order(b) ? `${a}+${b}` : `${b}+${a}`;
}

interface Candidate {
  readonly facts: readonly DependFact[]; // in table order
  readonly settled: number;
  readonly gains: readonly number[];
}

function single(counts: StartCounts, a: DependFact): Candidate {
  const v = stop(n(counts, a));
  return { facts: [a], settled: v, gains: [v] };
}

function pair(counts: StartCounts, a: DependFact, b: DependFact): Candidate {
  const ab = n(counts, pairKey(a, b));
  const na = n(counts, a);
  const nb = n(counts, b);
  return {
    facts: [a, b],
    settled: stop(na + nb + ab),
    gains: [stop(na + ab), stop(nb + ab)],
  };
}

/** Larger settled first; a pair before a single; then the earlier first fact, then the second. */
function better(x: Candidate, y: Candidate): boolean {
  if (x.settled !== y.settled) return x.settled > y.settled;
  if (x.facts.length !== y.facts.length) return x.facts.length > y.facts.length;
  for (let i = 0; i < x.facts.length; i += 1) {
    const dx = order(x.facts[i] as DependFact);
    const dy = order(y.facts[i] as DependFact);
    if (dx !== dy) return dx < dy;
  }
  return false;
}

interface Plan {
  readonly state: StartState;
  readonly counts: StartCounts;
  readonly few: boolean;
  readonly least: number;
  readonly free: number;
}

function planFor(state: StartState, counts: StartCounts): Plan {
  const total = stop(counts.fits + counts.depends);
  const few = total < FEW;
  return {
    state,
    counts,
    few,
    least: few ? 1 : Math.max(5, Math.ceil(0.02 * total)),
    free: Math.max(0, 2 - state.asked.length),
  };
}

function askable(plan: Plan, f: QuestionFact): boolean {
  const { state } = plan;
  return !state.facts[f] && !state.asked.includes(f) && !state.skipped.includes(f);
}

/** Rule 3: the allowed set of depend facts that settles the most. */
function bestSet(plan: Plan): readonly DependFact[] {
  const facts = DEPEND_FACTS.filter((f) => askable(plan, f));
  const candidates: Candidate[] = facts.map((a) => single(plan.counts, a));
  if (plan.free >= 2) {
    for (const [i, a] of facts.entries()) {
      for (const b of facts.slice(i + 1)) candidates.push(pair(plan.counts, a, b));
    }
  }
  let best: Candidate | null = null;
  for (const c of candidates) {
    if (c.gains.some((g) => g < plan.least)) continue;
    if (best === null || better(c, best)) best = c;
  }
  return best?.facts ?? [];
}

/** Rule 4: pay, when most roles that fit state it. */
function wantsPay(plan: Plan): boolean {
  const { counts } = plan;
  return (
    askable(plan, 'lowestPay') &&
    counts.fits > PAY_ASK_ABOVE &&
    2 * counts.fitsStatingPay >= counts.fits
  );
}

function questions(plan: Plan): QuestionFact[] {
  if (plan.few || plan.free === 0) return [];
  const out: QuestionFact[] = [...bestSet(plan)];
  if (out.length < plan.free && wantsPay(plan)) out.push('lowestPay');
  return out.sort((a, b) => QUESTION_FACTS.indexOf(a) - QUESTION_FACTS.indexOf(b));
}

type Offer = StartCounts['widenings'][number];

function usable(plan: Plan, w: Offer): boolean {
  return (
    !plan.state.declined.includes(w.offer.kind) &&
    w.adds >= plan.least &&
    plan.counts.fits + w.adds < COUNT_STOP
  );
}

function biggerOffer(w: Offer, best: Offer): boolean {
  if (w.adds !== best.adds) return w.adds > best.adds;
  return WIDENING_KINDS.indexOf(w.offer.kind) < WIDENING_KINDS.indexOf(best.offer.kind);
}

/** Rule 5: the widening that adds the most; with nothing matching at all, similar titles first. */
function widening(plan: Plan): Widening | null {
  const { counts } = plan;
  if (counts.fits >= COUNT_STOP) return null;
  const usables = counts.widenings.filter((w) => usable(plan, w));
  const similar = usables.find((w) => w.offer.kind === 'similar_titles');
  if (counts.fits === 0 && similar) return similar.offer;
  let best: Offer | null = null;
  for (const w of usables) if (best === null || biggerOffer(w, best)) best = w;
  return best?.offer ?? null;
}

export function pickNext(state: StartState, counts: StartCounts): Next {
  const plan = planFor(state, counts);
  const ask = questions(plan);
  if (ask.length > 0) return { ask };
  const widen = widening(plan);
  return widen ? { widen } : { nothing: true };
}
