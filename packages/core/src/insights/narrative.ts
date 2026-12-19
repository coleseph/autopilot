/**
 * Weekly narrative (T-507). The text may only restate numbers that are in the computed stats
 * payload: `validateNarrative` extracts every number from a narrative and rejects the text when one
 * is not in `allowedNumbers(payload)`. `buildNarrative` is the deterministic template used today;
 * a model-written version must pass the same validator before it is shown.
 */
import { isPositive, resolved, type OutcomeFact } from './facts.js';
import { MIN_SAMPLE, recommend, type GroupEvidence, type Recommendation } from './rules.js';
import { rateOf, type Rate } from './stats.js';

export interface StatsPayload {
  readonly totals: {
    readonly submitted: number;
    readonly resolved: number;
    readonly positive: number;
    readonly pending: number;
  };
  /** Interview-track reply rate over resolved applications; null with nothing resolved. */
  readonly overall: Rate | null;
  readonly minSample: number;
  readonly recommendations: readonly Recommendation[];
}

export function computeStats(facts: readonly OutcomeFact[]): StatsPayload {
  const done = resolved(facts);
  const positive = done.filter(isPositive).length;
  return {
    totals: {
      submitted: facts.length,
      resolved: done.length,
      positive,
      pending: facts.length - done.length,
    },
    overall: done.length === 0 ? null : rateOf(positive, done.length),
    minSample: MIN_SAMPLE,
    recommendations: recommend(facts),
  };
}

export const pct = (x: number): string => String(Math.round(x * 100));
/** Never claims certainty: a probability shows as at most 99%. */
export const confidencePct = (x: number): string => String(Math.min(99, Math.round(x * 100)));

function groupNumbers(g: GroupEvidence, out: Set<string>): void {
  for (const v of [String(g.n), String(g.k), pct(g.mean), pct(g.lo), pct(g.hi)]) out.add(v);
  out.add(pct(g.level));
}

/** Every number a narrative may contain. */
export function allowedNumbers(p: StatsPayload): Set<string> {
  const out = new Set<string>([
    String(p.totals.submitted),
    String(p.totals.resolved),
    String(p.totals.positive),
    String(p.totals.pending),
    String(p.minSample),
  ]);
  if (p.overall) groupNumbers({ label: 'overall', ...p.overall }, out);
  for (const r of p.recommendations) {
    groupNumbers(r.better, out);
    groupNumbers(r.worse, out);
    out.add(confidencePct(r.confidence));
    if (r.action.kind === 'set_min_fit') out.add(String(r.action.value));
    if (r.action.kind === 'apply_early') out.add(String(r.action.maxPostingAgeDays));
  }
  return out;
}

export interface NarrativeCheck {
  readonly ok: boolean;
  readonly unknown: readonly string[];
}

export function validateNarrative(text: string, p: StatsPayload): NarrativeCheck {
  const allowed = allowedNumbers(p);
  const unknown: string[] = [];
  for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const token = m[0].replace(/,/g, '');
    if (!allowed.has(token)) unknown.push(token);
  }
  return { ok: unknown.length === 0, unknown };
}

function describe(r: Recommendation): string {
  const { better: a, worse: b } = r;
  const rates = `${pct(a.mean)}% of applications ${a.label} reached an interview-track reply (${a.k} of ${a.n}) against ${pct(b.mean)}% ${b.label} (${b.k} of ${b.n}); we are ${confidencePct(r.confidence)}% sure the difference is real.`;
  switch (r.action.kind) {
    case 'set_min_fit':
      return `Consider a minimum fit of ${r.action.value}: ${rates}`;
    case 'attach_cover_letter':
      return `Consider attaching a cover letter: ${rates}`;
    case 'apply_early':
      return `Consider applying within ${r.action.maxPostingAgeDays} days of posting: ${rates}`;
  }
}

export function buildNarrative(p: StatsPayload): string {
  const t = p.totals;
  if (t.resolved === 0) {
    return `You have ${t.submitted} submitted applications, ${t.pending} still waiting on an outcome. There is nothing to compare yet.`;
  }
  const head = `Of ${t.resolved} applications with a known outcome, ${t.positive} led to an interview-track reply${
    p.overall
      ? ` (${pct(p.overall.mean)}%, likely between ${pct(p.overall.lo)}% and ${pct(p.overall.hi)}%)`
      : ''
  }. ${t.pending} are still pending.`;
  if (p.recommendations.length === 0) {
    return `${head} No recommendation yet: each group needs at least ${p.minSample} resolved applications and a clear difference.`;
  }
  return [head, ...p.recommendations.map(describe)].join('\n');
}

export function buildValidatedNarrative(facts: readonly OutcomeFact[]): {
  stats: StatsPayload;
  narrative: string;
} {
  const stats = computeStats(facts);
  const narrative = buildNarrative(stats);
  const check = validateNarrative(narrative, stats);
  if (!check.ok)
    throw new Error(`narrative has numbers outside the stats: ${check.unknown.join(',')}`);
  return { stats, narrative };
}
