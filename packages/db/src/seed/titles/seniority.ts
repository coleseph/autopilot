/** Seniority vocabulary and the IC / manager tracks (T-201, D-14). */
import { normalizeTitle } from './normalize.js';

export type SeniorityTrack = 'ic' | 'manager';

export interface SeniorityLevel {
  readonly key: string;
  readonly label: string;
  /** Orders levels within a track. */
  readonly rank: number;
  readonly track: SeniorityTrack;
}

export const SENIORITY_LEVELS: readonly SeniorityLevel[] = [
  { key: 'intern', label: 'Intern', rank: 0, track: 'ic' },
  { key: 'junior', label: 'Junior / Associate', rank: 1, track: 'ic' },
  { key: 'mid', label: 'Mid-level', rank: 2, track: 'ic' },
  { key: 'senior', label: 'Senior', rank: 3, track: 'ic' },
  { key: 'staff', label: 'Staff', rank: 4, track: 'ic' },
  { key: 'principal', label: 'Principal', rank: 5, track: 'ic' },
  { key: 'distinguished', label: 'Distinguished / Fellow', rank: 6, track: 'ic' },
  { key: 'manager', label: 'Manager', rank: 4, track: 'manager' },
  { key: 'senior_manager', label: 'Senior Manager', rank: 5, track: 'manager' },
  { key: 'director', label: 'Director / Head of', rank: 6, track: 'manager' },
  { key: 'senior_director', label: 'Senior Director', rank: 7, track: 'manager' },
  { key: 'vp', label: 'Vice President', rank: 8, track: 'manager' },
  { key: 'c_level', label: 'C-level', rank: 9, track: 'manager' },
];

/** Words that make "manager" an IC job title, not a people-management level. */
const IC_MANAGER_PREFIX = new Set([
  'product',
  'program',
  'project',
  'account',
  'customer',
  'community',
  'brand',
  'content',
  'office',
  'social',
  'partner',
  'release',
  'delivery',
  'technical',
]);

/** Ordered: the first matching rule wins, so more senior rules come first. */
const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bchief\b|^c[a-z]o\b/, 'c_level'],
  [/\bsenior director\b/, 'senior_director'],
  [/\bvice president\b/, 'vp'],
  [/\bdirector\b|\bhead\b/, 'director'],
  [/\bsenior (engineering |data |design |security )?manager\b/, 'senior_manager'],
  [/\bdistinguished\b|\bfellow\b/, 'distinguished'],
  [/\bprincipal\b/, 'principal'],
  [/\bstaff\b/, 'staff'],
  [/\bsenior\b|\blead\b/, 'senior'],
  [/\bintern(ship)?\b/, 'intern'],
  [/\bjunior\b|\bassociate\b|\bentry level\b/, 'junior'],
];

/** The seniority key implied by a title, or null when it carries no level word. */
export function parseSeniority(title: string): string | null {
  const n = normalizeTitle(title);
  for (const [re, key] of RULES) if (re.test(n)) return key;
  const tokens = n.split(' ');
  const i = tokens.lastIndexOf('manager');
  if (i === 0) return 'manager';
  if (i > 0) {
    const before = tokens[i - 1] ?? '';
    return IC_MANAGER_PREFIX.has(before) ? null : 'manager';
  }
  return null;
}
