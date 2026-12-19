/** Company name normalization for excluded-company matching (T-204). Matching is by company id; names are only resolved to ids. */
const SUFFIXES = new Set([
  'inc',
  'incorporated',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'co',
  'company',
  'plc',
  'gmbh',
  'lp',
  'llp',
]);

/** Lowercase, strip accents, punctuation and legal suffixes: "Acme, Inc." and "ACME" both become "acme". */
export function normalizeCompanyName(name: string): string {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '');
  while (words.length > 1 && SUFFIXES.has(words[words.length - 1] ?? '')) words.pop();
  return words.join(' ');
}

/** True when the job's company id is on the user's excluded list. */
export function isExcludedCompany(companyId: string | null, excluded: readonly string[]): boolean {
  return companyId !== null && excluded.includes(companyId);
}
