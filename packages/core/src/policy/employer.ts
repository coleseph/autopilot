/**
 * The current-employer rule for the send gate (T-998). Pure and deterministic. The person names who they
 * work for now (one or two employers, or none) and says whether to apply there; no answer at all is
 * "not asked yet" and is never read as "no". Matching is by company id when it is known, then by the
 * folded name, and a name that only partly matches holds the send and asks (an uncertain match).
 *
 * Nothing here logs or returns a name: the verdict is one word, so no event, log or model call built
 * from it can carry the employer (the name is S2 and never_llm in the register).
 */
import { normalizeCompanyName } from '../preferences/company.js';

export type EmployerVerdict = 'unanswered' | 'clear' | 'never' | 'uncertain';

/** One stored answer, as the send loader reads it. `none` is the single "no employer now" state. */
export interface EmployerAnswerFact {
  readonly kind: 'employer' | 'none';
  readonly answer: 'never' | 'usual' | 'left' | null;
  /** The folded name (normalizeCompanyName); null for `none`. */
  readonly nameKey: string | null;
  readonly companyId: string | null;
}

export interface EmployerJob {
  /** The job's company and the company its `duplicate_of` points to. */
  readonly companyIds: readonly string[];
  /** The job's company name as stored, to match against names of employers with no company record. */
  readonly companyNames: readonly string[];
}

/** A folded name without a leading "the", so "the walt disney" and "walt disney" are one name. */
const bare = (k: string): string => (k.startsWith('the ') && k.length > 4 ? k.slice(4) : k);

/** True when the words of one name appear whole and in order inside the other ("disney" in "the walt disney company"). */
const partlyMatches = (a: string, b: string): boolean =>
  a !== '' && b !== '' && a !== b && (` ${a} `.includes(` ${b} `) || ` ${b} `.includes(` ${a} `));

/**
 * `unanswered`: nothing stored yet, every automatic send waits. `never`: the job is at an employer the
 * person chose never to apply to. `uncertain`: the names only partly match one, so the send holds and
 * asks. `clear`: answered, and this job is not at an excluded employer.
 */
export function employerVerdict(
  answers: readonly EmployerAnswerFact[],
  job: EmployerJob,
): EmployerVerdict {
  if (answers.length === 0) return 'unanswered';
  const keys = job.companyNames.map((n) => bare(normalizeCompanyName(n))).filter((k) => k !== '');
  // A job that names no company cannot be told apart from the excluded one: hold and ask.
  const nameless = keys.length === 0 && job.companyIds.length === 0;
  const found = answers.map((a) => (nameless ? holdsNever(a) : matchNever(a, job, keys)));
  if (found.includes('never')) return 'never';
  return found.includes('uncertain') ? 'uncertain' : 'clear';
}

/** A job with no company at all holds against any stored `never`. */
const holdsNever = (a: EmployerAnswerFact): 'uncertain' | null =>
  a.kind === 'employer' && a.answer === 'never' ? 'uncertain' : null;

/** What one stored answer says about this job: only an employer chosen `never` can match. */
function matchNever(
  a: EmployerAnswerFact,
  job: EmployerJob,
  keys: readonly string[],
): 'never' | 'uncertain' | null {
  if (a.kind !== 'employer' || a.answer !== 'never') return null;
  if (a.companyId !== null && job.companyIds.includes(a.companyId)) return 'never';
  const key = a.nameKey === null ? null : bare(a.nameKey);
  if (key === null) return null;
  if (keys.includes(key)) return 'never';
  return keys.some((k) => partlyMatches(k, key)) ? 'uncertain' : null;
}
