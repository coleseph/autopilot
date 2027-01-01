/**
 * Fit scoring for one (profile, job) pair (T-309, doc 04 section 10):
 *
 *   1. hard filters drop the pair entirely (closed, excluded company, pay below floor, work mode,
 *      outside the user's area without relocation);
 *   2. knockouts the user's confirmed answers rule out zero the score (AC 2), and knockouts the
 *      user has not answered are reported as unknowns, never guessed;
 *   3. otherwise the weighted components are summed over the ones that could be computed and
 *      calibrated to 0..100 with a versioned curve.
 *
 * Every result stores its components and a deterministic explanation (AC 1). The rerank
 * component is supplied by the caller from the low-effort model pass over the top 20 only.
 */
import { meetsCompFloor } from '../preferences/comp.js';
import {
  compFit,
  locationFit,
  physicalMatch,
  recency,
  requirementCoverage,
  seniorityFit,
} from './components.js';
import { calibrate, CURRENT_FIT_WEIGHTS, type FitWeights } from './weights.js';
import {
  COMPONENT_KEYS,
  type Component,
  type ComponentKey,
  type Components,
  type FilterReason,
  type FitResult,
  type JobFacts,
  type KnockoutHit,
  type SeekerFacts,
} from './types.js';
import { employmentTypesFor } from './work-types.js';

/** A job with no known work mode, or a person who chose none, is never left out. */
function allowsWorkMode(modes: SeekerFacts['workModes'], mode: JobFacts['remoteType']): boolean {
  return mode === null || modes.length === 0 || modes.includes(mode);
}

/** A job that states no type, or a person who chose none, is never left out. */
function allowsEmploymentType(choice: SeekerFacts['workTypes'], stated: string | null): boolean {
  const allowed = employmentTypesFor(choice);
  return (
    allowed === undefined || stated === null || (allowed as readonly string[]).includes(stated)
  );
}

/** First hard filter the pair fails, or null. Unknown data never filters. */
export function hardFilter(job: JobFacts, seeker: SeekerFacts, now: Date): FilterReason | null {
  if (job.closedAt !== null && job.closedAt.getTime() <= now.getTime()) return 'job_closed';
  if (job.companyId !== null && seeker.excludedCompanyIds.includes(job.companyId))
    return 'company_excluded';
  const sameCurrency = job.compCurrency === null || job.compCurrency === seeker.compCurrency;
  if (sameCurrency && !meetsCompFloor(seeker.compFloor, job.compMax ?? job.compMin))
    return 'below_comp_floor';
  if (!allowsWorkMode(seeker.workModes, job.remoteType)) return 'work_mode';
  if (!allowsEmploymentType(seeker.workTypes, job.employmentType)) return 'work_type';
  if (
    job.remoteType !== 'remote' &&
    seeker.relocationOk !== true &&
    physicalMatch(job, seeker) === false
  )
    return 'location';
  return null;
}

/** Splits the job's knockouts into those the user's answers rule out and those still unanswered. */
export function evaluateKnockouts(
  job: JobFacts,
  seeker: SeekerFacts,
): { hits: KnockoutHit[]; unknowns: KnockoutHit[] } {
  const hits: KnockoutHit[] = [];
  const unknowns: KnockoutHit[] = [];
  const e = seeker.eligibility;
  for (const k of job.knockouts) {
    const hit: KnockoutHit = { kind: k.kind, detail: k.detail };
    let verdict: boolean | null;
    switch (k.kind) {
      case 'citizenship':
        verdict = e.usPerson === null ? null : !e.usPerson;
        break;
      case 'no_sponsorship':
        verdict = e.sponsorshipRequired;
        break;
      case 'clearance':
        verdict = e.clearance === null ? null : e.clearance === 'none';
        break;
      case 'on_site':
        verdict =
          seeker.workModes.length === 0
            ? null
            : !seeker.workModes.includes('onsite') && !seeker.workModes.includes('hybrid');
        break;
      default:
        // Licences and free-form requirements can't be checked against stored answers.
        verdict = null;
    }
    if (verdict === true) hits.push(hit);
    else if (verdict === null) unknowns.push(hit);
  }
  return { hits, unknowns };
}

export function computeComponents(
  job: JobFacts,
  seeker: SeekerFacts,
  now: Date,
  rerank: Component | null,
): Components {
  return {
    requirementCoverage: requirementCoverage(job, seeker),
    seniorityFit: seniorityFit(job, seeker),
    compFit: compFit(job, seeker),
    locationFit: locationFit(job, seeker),
    recency: recency(job, now),
    rerank: rerank ?? { value: null, note: 'not reranked' },
  };
}

/** Weighted mean over the components that have a value; 0 when none do. */
export function weightedSum(components: Components, w: FitWeights): number {
  let num = 0;
  let den = 0;
  for (const key of COMPONENT_KEYS) {
    const v = components[key].value;
    if (v === null) continue;
    num += w.weights[key] * v;
    den += w.weights[key];
  }
  return den === 0 ? 0 : num / den;
}

export const COMPONENT_LABEL: Readonly<Record<ComponentKey, string>> = {
  requirementCoverage: 'skills',
  seniorityFit: 'level',
  compFit: 'pay',
  locationFit: 'location',
  recency: 'freshness',
  rerank: 'model review',
};

export const KNOCKOUT_LABEL: Readonly<Record<KnockoutHit['kind'], string>> = {
  citizenship: 'citizenship',
  clearance: 'security clearance',
  licence: 'licence',
  on_site: 'on-site work',
  no_sponsorship: 'no visa sponsorship',
  other: 'a stated requirement',
};

const knockoutText = (k: KnockoutHit): string =>
  k.detail ? `${KNOCKOUT_LABEL[k.kind]} (${k.detail})` : KNOCKOUT_LABEL[k.kind];

/** Deterministic, number-free-of-invention summary built only from the components. */
export function explain(
  components: Components,
  hits: readonly KnockoutHit[],
  unknowns: readonly KnockoutHit[],
): string {
  if (hits.length > 0) return `Ruled out: requires ${hits.map(knockoutText).join(', ')}.`;
  const scored: { k: ComponentKey; value: number; note: string }[] = [];
  for (const k of COMPONENT_KEYS) {
    const c = components[k];
    if (k !== 'rerank' && c.value !== null) scored.push({ k, value: c.value, note: c.note });
  }
  const strong = scored
    .filter((x) => x.value >= 0.8)
    .map((x) => `${COMPONENT_LABEL[x.k]} (${x.note})`);
  const weak = scored
    .filter((x) => x.value < 0.5)
    .map((x) => `${COMPONENT_LABEL[x.k]} (${x.note})`);
  const parts: string[] = [];
  if (strong.length > 0) parts.push(`Strong on ${strong.join(', ')}.`);
  if (weak.length > 0) parts.push(`Weaker on ${weak.join(', ')}.`);
  if (unknowns.length > 0) parts.push(`Check: requires ${unknowns.map(knockoutText).join(', ')}.`);
  if (parts.length === 0) parts.push('An average match on every measure we could check.');
  return parts.join(' ');
}

export interface ScoreOptions {
  readonly now: Date;
  readonly weights?: FitWeights;
  /** The rerank pass's value and its written reason, for the top 20 only. */
  readonly rerank?: Component | null;
}

export function scoreFit(job: JobFacts, seeker: SeekerFacts, opts: ScoreOptions): FitResult {
  const w = opts.weights ?? CURRENT_FIT_WEIGHTS;
  const reason = hardFilter(job, seeker, opts.now);
  if (reason !== null) return { status: 'filtered', reason, weightsVersion: w.version };
  const components = computeComponents(job, seeker, opts.now, opts.rerank ?? null);
  const { hits, unknowns } = evaluateKnockouts(job, seeker);
  const raw = Math.round(weightedSum(components, w) * 1000) / 1000;
  const explanation = explain(components, hits, unknowns);
  return {
    status: hits.length > 0 ? 'knocked_out' : 'scored',
    score: hits.length > 0 ? 0 : calibrate(raw, w.knots),
    raw,
    components,
    knockouts: hits,
    unknowns,
    explanation,
    weightsVersion: w.version,
  };
}
