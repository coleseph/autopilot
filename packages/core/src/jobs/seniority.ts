/**
 * Seniority from the title (T-306 section 3.2). Keys match seniority_levels (T-201).
 * Ordered rules, most specific and most senior first; the first match wins.
 */
export type SenioritySource = 'title' | 'model' | 'none';

export const SENIORITY_KEYS = [
  'intern',
  'junior',
  'mid',
  'senior',
  'staff',
  'principal',
  'distinguished',
  'manager',
  'senior_manager',
  'director',
  'senior_director',
  'vp',
  'c_level',
] as const;
export type SeniorityKey = (typeof SENIORITY_KEYS)[number];

/** Nouns that make "manager" a role (Product Manager) rather than a people-management level. */
const ROLE_MANAGER_PREFIX = new Set([
  'product',
  'program',
  'project',
  'account',
  'customer',
  'customer success',
  'success',
  'engagement',
  'relationship',
  'community',
  'brand',
  'content',
  'office',
  'social',
  'partner',
  'release',
  'delivery',
  'technical program',
  'business',
  'marketing',
  'operations',
  'category',
  'store',
  'property',
  'case',
  'event',
  'portfolio',
  'territory',
  'channel',
  'talent',
  'procurement',
  'vendor',
  'finance',
  'payroll',
  'merchandising',
]);

const WORDS = (t: string) =>
  t
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^a-z0-9+#&/. -]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function managerLevel(n: string): SeniorityKey | null {
  const tokens = n.split(' ');
  const i = tokens.lastIndexOf('manager');
  if (i < 0) return null;
  const prev1 = tokens[i - 1] ?? '';
  const prev2 = i > 1 ? `${tokens[i - 2] ?? ''} ${prev1}` : prev1;
  if (ROLE_MANAGER_PREFIX.has(prev1) || ROLE_MANAGER_PREFIX.has(prev2)) return null;
  return /\b(senior|sr)\b/.test(n) ? 'senior_manager' : 'manager';
}

/** The level a title implies, or null when the title carries no level word. */
export function inferSeniority(title: string): SeniorityKey | null {
  const n = WORDS(title);
  if (n === '') return null;
  if (
    /\bchief\b|^c[a-z]o\b|\bcto\b|\bceo\b|\bcfo\b|\bcoo\b|\bcio\b|\bciso\b|\bcmo\b|\bcpo\b/.test(n)
  )
    return 'c_level';
  if (
    /\b(senior|sr|executive) (director|head)\b|\bsenior director\b|\bsvp\b|\bsenior vice president\b/.test(
      n,
    )
  ) {
    return /\bsvp\b|vice president/.test(n) ? 'vp' : 'senior_director';
  }
  if (/\bvice president\b|\bvp\b|\bavp\b/.test(n)) return 'vp';
  if (/\bdirector\b|\bhead of\b|\bhead,/.test(n)) return 'director';
  if (/\bdistinguished\b|\bfellow\b/.test(n)) return 'distinguished';
  if (/\bprincipal\b/.test(n)) return 'principal';
  if (/\bstaff\b/.test(n) && !/\bstaff (accountant|nurse|attorney|writer|auditor)\b/.test(n))
    return 'staff';
  const mgr = managerLevel(n);
  if (mgr !== null) return mgr;
  if (/\b(intern|internship|co-?op|apprentice|working student)\b/.test(n)) return 'intern';
  if (/\bteam lead\b|\bengineering lead\b|\btech lead\b|\btechnical lead\b/.test(n))
    return 'senior';
  if (
    /\b(senior|sr)\b|\blead\b|\biii\b|\blevel 3\b|\bl5\b|\b(engineer|developer|scientist|analyst|designer) 3\b/.test(
      n,
    )
  ) {
    return 'senior';
  }
  if (
    /\bii\b|\bmid(-| )?level\b|\bintermediate\b|\blevel 2\b|\b(engineer|developer|scientist|analyst|designer) 2\b/.test(
      n,
    )
  ) {
    return 'mid';
  }
  if (
    /\b(junior|jr|associate|new grad(uate)?|entry(-| )?level|graduate|early career)\b|\bi\b$|\blevel 1\b|\b(engineer|developer|scientist|analyst|designer) 1\b/.test(
      n,
    )
  ) {
    return 'junior';
  }
  if (/\biv\b|\blevel 4\b|\b(engineer|developer|scientist|analyst) 4\b/.test(n)) return 'staff';
  return null;
}

/** Maps the model's coarse seniority (extractRequirements) onto seniority_levels keys. */
export function fromModelSeniority(s: string | null | undefined): SeniorityKey | null {
  switch (s) {
    case 'intern':
    case 'junior':
    case 'mid':
    case 'senior':
    case 'staff':
    case 'principal':
    case 'manager':
    case 'director':
      return s;
    case 'executive':
      return 'c_level';
    default:
      return null;
  }
}
