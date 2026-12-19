/** Global and per-user banned phrases (T-209). Matching is case-insensitive on whole words. */
export const BANNED_PHRASES_VERSION = 1;
export const MAX_USER_BANNED_PHRASES = 100;
export const MAX_PHRASE_LENGTH = 80;

/** Generic AI and application-letter clichés that make materials read as boilerplate. */
export const GLOBAL_BANNED_PHRASES: readonly string[] = [
  'delve',
  'tapestry',
  'testament to',
  "in today's fast-paced world",
  'in the ever-evolving landscape',
  'rich tapestry',
  'passionate about leveraging',
  'results-driven professional',
  'proven track record',
  'think outside the box',
  'team player',
  'go-getter',
  'synergy',
  'dynamic environment',
  'I am writing to express my interest',
  'I am excited to apply',
  'unlock the power of',
  'game-changer',
  'seamlessly',
  'spearheaded',
];

export function normalizePhrase(phrase: string): string {
  return phrase.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Normalizes, drops empties and duplicates, and enforces the limits. Throws RangeError beyond them. */
export function cleanUserPhrases(phrases: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of phrases) {
    const p = normalizePhrase(raw);
    if (p === '' || seen.has(p)) continue;
    if (p.length > MAX_PHRASE_LENGTH) throw new RangeError('phrase too long');
    seen.add(p);
    out.push(p);
  }
  if (out.length > MAX_USER_BANNED_PHRASES) throw new RangeError('too many phrases');
  return out;
}

/** The global list followed by the user's own, without duplicates. */
export function mergeBannedPhrases(userPhrases: readonly string[]): string[] {
  const all = [...GLOBAL_BANNED_PHRASES, ...userPhrases].map(normalizePhrase);
  return [...new Set(all)];
}

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Returns the banned phrases (normalized) that occur in `text`. */
export function findBannedPhrases(text: string, phrases: readonly string[]): string[] {
  const haystack = text.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
  const hits: string[] = [];
  for (const p of phrases.map(normalizePhrase)) {
    if (p === '') continue;
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escape(p)}(?![\\p{L}\\p{N}])`, 'u');
    if (re.test(haystack)) hits.push(p);
  }
  return hits;
}
