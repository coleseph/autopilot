/**
 * Title normalisation (T-201). Pure; shared by the seed importer and the search
 * service so a query and a stored title are folded the same way.
 */

/** Single-token abbreviations expanded to their full words. */
const ABBREVIATIONS: Readonly<Record<string, string>> = {
  ml: 'machine learning',
  mle: 'machine learning engineer',
  eng: 'engineer',
  engr: 'engineer',
  swe: 'software engineer',
  sde: 'software engineer',
  sdet: 'software development engineer test',
  sre: 'site reliability engineer',
  sr: 'senior',
  jr: 'junior',
  mgr: 'manager',
  dev: 'developer',
  // In this market (D-14) "PM" most often means product manager.
  pm: 'product manager',
  pgm: 'program manager',
  tpm: 'technical program manager',
  em: 'engineering manager',
  vp: 'vice president',
  dir: 'director',
  assoc: 'associate',
  se: 'solutions engineer',
  csm: 'customer success manager',
  ae: 'account executive',
  sdr: 'sales development representative',
  bdr: 'business development representative',
  ds: 'data scientist',
  da: 'data analyst',
  de: 'data engineer',
};

/** Multi-word spellings folded to one canonical form before tokenising. */
const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bfront[\s-]?end\b/g, 'frontend'],
  [/\bback[\s-]?end\b/g, 'backend'],
  [/\bfull[\s-]?stack\b/g, 'fullstack'],
  [/\bdev[\s-]?ops\b/g, 'devops'],
  [/\bdata[\s-]?ops\b/g, 'dataops'],
  [/\bml[\s-]?ops\b/g, 'mlops'],
  [/\bsite reliability\b/g, 'site reliability'],
  [/\bvice[\s-]president\b/g, 'vice president'],
  [/\bproduct[\s-]owner\b/g, 'product owner'],
];

const STOPWORDS: ReadonlySet<string> = new Set(['of', 'the', 'a', 'an', 'for', 'in', 'to']);

/** Lowercase, strip punctuation, fold spelling variants, expand abbreviations. */
export function normalizeTitle(raw: string): string {
  let s = raw.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
  s = s
    .replace(/&/g, ' and ')
    .replace(/[/\\|,;:()[\]{}"'’`.]+/g, ' ')
    .replace(/[-–—_]+/g, ' ');
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  const out: string[] = [];
  for (const token of s.split(/\s+/)) {
    if (token === '' || STOPWORDS.has(token)) continue;
    out.push(ABBREVIATIONS[token] ?? token);
  }
  return out.join(' ').replace(/\s+/g, ' ').trim();
}

/** Normalised tokens, for coverage scoring. */
export function titleTokens(raw: string): string[] {
  const n = normalizeTitle(raw);
  return n === '' ? [] : n.split(' ');
}
