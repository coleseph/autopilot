/**
 * The fit components (doc 04 section 10), each a pure function returning a value in 0..1 or null
 * when it cannot be judged. Null is not zero: the caller redistributes a missing component's
 * weight, so a posting that omits pay is neither rewarded nor punished for it.
 */
import type { SeniorityKey } from '../jobs/seniority.js';
import { locationMatches, type ParsedLocation } from '../preferences/location.js';
import type { Component, JobFacts, JobPlace, JobRequirement, SeekerFacts } from './types.js';

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

// ------------------------------------------------------------------ requirement coverage

/** Tokens of a skill or requirement: lowercase, split on anything but letters, digits, `+`, `#`, `.`. */
export function skillTokens(s: string): string[] {
  const out: string[] = [];
  for (const raw of s.toLowerCase().split(/[^\p{L}\p{N}+#.]+/u)) {
    // Sentence dots are not part of a token ("Python." -> python), version dots are (node.js).
    let t = raw;
    while (t.endsWith('.')) t = t.slice(0, -1);
    if (t !== '') out.push(t);
  }
  return out;
}

/** True when the token sequence `needle` occurs contiguously in `hay`. Linear in practice; no regex. */
function containsSeq(hay: readonly string[], needle: readonly string[]): boolean {
  if (needle.length === 0 || needle.length > hay.length) return false;
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

const SCORED_KINDS = new Set<JobRequirement['kind']>([
  'skill',
  'certification',
  'language',
  'experience',
]);

/** Whether the seeker meets one requirement; null when it can't be told (e.g. years unknown). */
export function meetsRequirement(
  req: JobRequirement,
  skills: readonly (readonly string[])[],
  yearsExperience: number | null,
): boolean | null {
  const text = skillTokens(req.text);
  const named = skills.some((s) => containsSeq(text, s));
  if (req.kind === 'experience' && req.years !== null) {
    if (yearsExperience === null) return named ? true : null;
    // Within a year of the ask counts: postings round, and so do resumes.
    return yearsExperience + 1 >= req.years;
  }
  return named;
}

/** Required items count fully, preferred ones half. Education and authorization are left to knockouts and review. */
export function requirementCoverage(job: JobFacts, seeker: SeekerFacts): Component {
  const reqs = job.requirements.filter((r) => SCORED_KINDS.has(r.kind));
  if (reqs.length === 0) return { value: null, note: 'no requirements listed' };
  const skills = seeker.skills.map(skillTokens).filter((t) => t.length > 0);
  let got = 0;
  let total = 0;
  let requiredMet = 0;
  let requiredAll = 0;
  for (const r of reqs) {
    const w = r.required ? 1 : 0.5;
    const met = meetsRequirement(r, skills, seeker.yearsExperience);
    if (met === null) continue;
    total += w;
    if (met) got += w;
    if (r.required) {
      requiredAll += 1;
      if (met) requiredMet += 1;
    }
  }
  if (total === 0) return { value: null, note: 'requirements not comparable' };
  return { value: round3(got / total), note: `${requiredMet}/${requiredAll} required` };
}

// ------------------------------------------------------------------ seniority

/** Rank on one ladder; the management track sits half a step above the IC level it is usually hired against. */
const RANK: Readonly<Record<SeniorityKey, readonly [number, 'ic' | 'mgmt']>> = {
  intern: [0, 'ic'],
  junior: [1, 'ic'],
  mid: [2, 'ic'],
  senior: [3, 'ic'],
  staff: [4, 'ic'],
  principal: [5, 'ic'],
  distinguished: [6, 'ic'],
  manager: [3.5, 'mgmt'],
  senior_manager: [4.5, 'mgmt'],
  director: [5.5, 'mgmt'],
  senior_director: [6.5, 'mgmt'],
  vp: [7.5, 'mgmt'],
  c_level: [8.5, 'mgmt'],
};

/** 1 at the same level, 0.6 one step away, 0.25 two steps, else 0; switching track costs a step. */
export function seniorityDistanceValue(a: SeniorityKey, b: SeniorityKey): number {
  const [ra, ta] = RANK[a];
  const [rb, tb] = RANK[b];
  const d = Math.abs(ra - rb) + (ta === tb ? 0 : 1);
  if (d < 0.75) return 1;
  if (d < 1.75) return 0.6;
  if (d < 2.75) return 0.25;
  return 0;
}

export function seniorityFit(job: JobFacts, seeker: SeekerFacts): Component {
  const targets = seeker.titles
    .map((t) => t.seniority)
    .filter((s): s is SeniorityKey => s !== null);
  if (job.seniority === null) return { value: null, note: 'job level unknown' };
  if (targets.length === 0) return { value: null, note: 'no target level' };
  const jobLevel = job.seniority;
  const best = Math.max(...targets.map((t) => seniorityDistanceValue(t, jobLevel)));
  return { value: best, note: `job ${jobLevel}` };
}

// ------------------------------------------------------------------ pay

/** 1 when the top of the range reaches the target, falling linearly to 0.3 at the floor. */
export function compFit(job: JobFacts, seeker: SeekerFacts): Component {
  const top = job.compMax ?? job.compMin;
  if (top === null) return { value: null, note: 'no pay listed' };
  if (job.compCurrency !== null && job.compCurrency !== seeker.compCurrency)
    return { value: null, note: `pay in ${job.compCurrency}` };
  const { compFloor: floor, compTarget: target } = seeker;
  if (target === null && floor === null) return { value: null, note: 'no pay preference' };
  const goal = target ?? floor ?? 0;
  if (top >= goal) return { value: 1, note: 'meets target' };
  const base = floor ?? goal * 0.8;
  if (top <= base) return { value: base === goal ? 0.3 : 0, note: 'below target' };
  return { value: round3(0.3 + (0.7 * (top - base)) / (goal - base)), note: 'below target' };
}

// ------------------------------------------------------------------ location

const bareRegion = (r: string | null): string | null =>
  r === null ? null : r.startsWith('US-') ? r.slice(3) : r;

export function asParsed(p: JobPlace): ParsedLocation {
  const geo = p.lat !== null && p.lon !== null ? { lat: p.lat, lng: p.lon } : null;
  return {
    text: '',
    kind: p.kind === 'remote' ? 'remote' : p.city !== null ? 'city' : 'state',
    city: p.city,
    region: bareRegion(p.region),
    country: 'US',
    geo,
    resolved: geo !== null,
  };
}

/** Whether a physical place of the job (onsite or hybrid) is inside the seeker's areas. */
export function physicalMatch(job: JobFacts, seeker: SeekerFacts): boolean | null {
  const places = job.locations.filter((l) => l.kind !== 'remote' && (l.country ?? 'US') === 'US');
  const areas = seeker.locations.filter((l) => l.kind !== 'remote');
  if (places.length === 0 || areas.length === 0) return null;
  return places.some((p) => locationMatches(areas, asParsed(p)));
}

export function locationFit(job: JobFacts, seeker: SeekerFacts): Component {
  const mode = job.remoteType;
  if (mode === 'remote') {
    if (seeker.workModes.length === 0 || seeker.workModes.includes('remote'))
      return { value: 1, note: 'remote' };
    return { value: 0.5, note: 'remote, not preferred' };
  }
  const match = physicalMatch(job, seeker);
  if (match === true) return { value: 1, note: 'in your area' };
  if (match === null) return { value: null, note: 'location unknown' };
  return seeker.relocationOk === true
    ? { value: 0.5, note: 'needs relocation' }
    : { value: 0, note: 'outside your area' };
}

// ------------------------------------------------------------------ recency

export const RECENCY_HALF_LIFE_DAYS = 14;
const DAY_MS = 86_400_000;

/** Halves every two weeks since posting; a likely ghost posting loses up to half again. */
export function recency(job: JobFacts, now: Date): Component {
  const posted = job.postedAt ?? job.firstSeenAt;
  if (posted === null) return { value: null, note: 'posting date unknown' };
  const days = Math.max(0, (now.getTime() - posted.getTime()) / DAY_MS);
  const ghost = clamp01(job.ghostScore ?? 0);
  const value = 0.5 ** (days / RECENCY_HALF_LIFE_DAYS) * (1 - 0.5 * ghost);
  return {
    value: round3(value),
    note: `${Math.floor(days)}d old${ghost >= 0.5 ? ', likely ghost' : ''}`,
  };
}
