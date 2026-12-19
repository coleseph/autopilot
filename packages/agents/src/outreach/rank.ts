/**
 * Role matching for discovered contacts (T-604 section 4.5). Pure keyword table; no model is used
 * because the structure is known. A candidate is bucketed by role title against the job's function,
 * at most three are kept per job, and role-only addresses (recruiting@, careers@) rank last.
 */
export type RoleBucket = 'hiring_manager' | 'recruiter' | 'team_member' | 'role_address';

export interface ContactCandidate {
  readonly name: string | null;
  readonly roleTitle: string | null;
  readonly email: string | null;
  readonly source: 'user' | 'company_page';
  readonly sourceUrl: string | null;
}

export const MAX_CONTACTS_PER_JOB = 3;

const FUNCTIONS: readonly (readonly [string, readonly string[]])[] = [
  [
    'engineering',
    [
      'engineer',
      'engineering',
      'developer',
      'software',
      'sre',
      'devops',
      'platform',
      'backend',
      'frontend',
      'infrastructure',
      'security',
      'cto',
    ],
  ],
  ['design', ['design', 'designer', 'ux', 'ui']],
  ['data', ['data', 'analytics', 'scientist', 'machine learning', 'ml']],
  ['product', ['product']],
  ['marketing', ['marketing', 'growth', 'brand']],
  ['sales', ['sales', 'account executive', 'revenue']],
];
const MANAGER_WORDS = ['manager', 'lead', 'head', 'director', 'vp', 'vice president', 'chief'];
const RECRUITER_WORDS = ['recruiter', 'recruiting', 'talent', 'people ops', 'sourcer', 'hr'];

function words(text: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (const ch of text.toLowerCase()) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9')) cur += ch;
    else {
      if (cur !== '') out.push(cur);
      cur = '';
    }
  }
  if (cur !== '') out.push(cur);
  return out;
}

/** Whole-word or whole-phrase match on a lowercased word list. */
function hasTerm(ws: readonly string[], term: string): boolean {
  const parts = term.split(' ');
  for (let i = 0; i + parts.length <= ws.length; i += 1) {
    if (parts.every((p, k) => ws[i + k] === p)) return true;
  }
  return false;
}

export function functionOf(text: string | null): string | null {
  if (text === null) return null;
  const ws = words(text);
  for (const [name, terms] of FUNCTIONS) if (terms.some((t) => hasTerm(ws, t))) return name;
  return null;
}

/** The bucket for a person, or null for `other` (dropped). */
export function bucketOf(roleTitle: string | null, jobFunction: string | null): RoleBucket | null {
  if (roleTitle === null) return null;
  const ws = words(roleTitle);
  if (RECRUITER_WORDS.some((t) => hasTerm(ws, t))) return 'recruiter';
  const sameFunction = jobFunction !== null && functionOf(roleTitle) === jobFunction;
  if (!sameFunction) return null;
  return MANAGER_WORDS.some((t) => hasTerm(ws, t)) ? 'hiring_manager' : 'team_member';
}

const ORDER: readonly RoleBucket[] = ['hiring_manager', 'recruiter', 'team_member', 'role_address'];

export interface RankedContact {
  readonly candidate: ContactCandidate;
  readonly bucket: RoleBucket;
}

/**
 * Keeps at most three candidates for a job, best bucket first. A candidate with no name is a role
 * address. Input order breaks ties, so the result is stable.
 */
export function rankCandidates(
  jobTitle: string,
  candidates: readonly ContactCandidate[],
): readonly RankedContact[] {
  const jobFunction = functionOf(jobTitle);
  const ranked: RankedContact[] = [];
  for (const candidate of candidates) {
    const bucket =
      candidate.name === null ? 'role_address' : bucketOf(candidate.roleTitle, jobFunction);
    if (bucket !== null) ranked.push({ candidate, bucket });
  }
  return ranked
    .map((r, i) => ({ r, i }))
    .sort((a, b) => ORDER.indexOf(a.r.bucket) - ORDER.indexOf(b.r.bucket) || a.i - b.i)
    .map((x) => x.r)
    .slice(0, MAX_CONTACTS_PER_JOB);
}
