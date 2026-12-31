/**
 * The word lists of the start page reader (T-866 D2). Built from plain rows, held in memory, and
 * read by pure functions: the visitor's words never reach Postgres.
 */
import { US_STATES, CITY_ALIASES } from '../jobs/locations.data.js';
import { foldPlace } from '../jobs/locations.js';
import { COMMON_WORDS, LADDER_WORDS } from './lexicon.data.js';

export interface TitleRow {
  readonly id: string;
  readonly title: string;
  /** For an alias row, the canonical title that search shows instead. */
  readonly canonicalTitle?: string | null;
}

export interface PlaceRow {
  readonly id: string;
  readonly name: string;
  readonly asciiName: string;
  /** ISO 3166-2, such as US-TX. */
  readonly region: string | null;
  readonly country: string;
  readonly population: number;
  readonly altNames?: readonly string[];
}

export interface TitleEntry {
  readonly id: string;
  readonly name: string;
}

interface SpellIndex {
  /** Edits of 1 (and 2 from 9 letters) to exactly one word, or null. */
  readonly fix: (word: string) => string | null;
}

export interface StartLexicon {
  readonly normalize: (s: string) => string;
  readonly titles: ReadonlyMap<string, TitleEntry>;
  readonly titleMaxWords: number;
  readonly places: ReadonlyMap<string, readonly PlaceRow[]>;
  readonly placeMaxWords: number;
  /** Words of every title: a one-word place that is one of them needs a lead word. */
  readonly titleWords: ReadonlySet<string>;
  readonly states: ReadonlyMap<string, string>;
  readonly spell: SpellIndex;
}

/** Plain lower-case fold used when the caller gives none. */
const plainNormalize = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['’`]/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** One stem for a singular and its plural: "engineers" and "engineer" meet. */
export function stem(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('es') && /(?:ch|sh|x|ss)es$/u.test(word)) {
    return word.slice(0, -2);
  }
  if (word.length > 3 && word.endsWith('s') && !/(?:ss|us|is)$/u.test(word)) {
    return word.slice(0, -1);
  }
  return word;
}

export const stemKey = (words: readonly string[]): string => words.map(stem).join(' ');

function pickEntry(
  map: Map<string, { entry: TitleEntry; exact: boolean }>,
  key: string,
  entry: TitleEntry,
  exact: boolean,
): void {
  const have = map.get(key);
  if (have === undefined || (exact && !have.exact)) map.set(key, { entry, exact });
}

function buildTitles(
  rows: readonly TitleRow[],
  normalize: (s: string) => string,
): { titles: Map<string, TitleEntry>; maxWords: number } {
  const levelFree = new Map<string, TitleEntry>();
  for (const r of rows) {
    const words = normalize(r.title).split(' ');
    if (r.canonicalTitle != null || LADDER_WORDS.has(words[0] ?? '')) continue;
    levelFree.set(stemKey(words), { id: r.id, name: r.title });
  }
  const picked = new Map<string, { entry: TitleEntry; exact: boolean }>();
  for (const r of rows) {
    const words = normalize(r.title).split(' ').filter(Boolean);
    // Only a rung at the front is a ladder word: "Warehouse Associate" keeps its noun.
    let skip = 0;
    while (skip < words.length - 1 && LADDER_WORDS.has(words[skip] ?? '')) skip++;
    const kept = words.slice(skip);
    if (kept.length === 0) continue;
    const key = stemKey(kept);
    const canon =
      r.canonicalTitle == null
        ? levelFree.get(key)
        : levelFree.get(stemKey(normalize(r.canonicalTitle).split(' ')));
    if (canon === undefined) continue;
    pickEntry(picked, key, canon, kept.length === words.length && r.canonicalTitle == null);
  }
  const titles = new Map([...picked].map(([k, v]) => [k, v.entry]));
  // "datascientist" and "dataengineer": people type two words as one.
  for (const [key, entry] of [...titles]) {
    const parts = key.split(' ');
    if (parts.length >= 2 && parts.length <= 3) {
      const joined = parts.join('');
      if (!titles.has(joined)) titles.set(joined, entry);
    }
  }
  const maxWords = Math.max(1, ...[...titles.keys()].map((k) => k.split(' ').length));
  return { titles, maxWords: Math.min(6, maxWords) };
}

function buildPlaces(rows: readonly PlaceRow[]): {
  places: Map<string, PlaceRow[]>;
  maxWords: number;
} {
  const places = new Map<string, PlaceRow[]>();
  const add = (key: string, p: PlaceRow): void => {
    const k = foldPlace(key);
    if (k === '') return;
    const list = places.get(k) ?? [];
    if (!list.includes(p)) list.push(p);
    places.set(k, list);
  };
  const us = rows.filter((p) => p.country === 'US');
  for (const p of us) {
    add(p.asciiName, p);
    add(p.name, p);
    for (const a of p.altNames ?? []) add(a, p);
  }
  for (const [alias, [city, region]] of Object.entries(CITY_ALIASES)) {
    const best = [...(places.get(foldPlace(city)) ?? [])]
      .filter((p) => region === null || p.region === region)
      .sort((a, b) => b.population - a.population)[0];
    if (best !== undefined) add(alias, best);
  }
  const maxWords = Math.max(1, ...[...places.keys()].map((k) => k.split(' ').length));
  return { places, maxWords: Math.min(4, maxWords) };
}

/** Optimal string alignment distance, cut off above `max`. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, (prev2[j - 2] ?? 0) + 1);
      }
      row.push(v);
    }
    prev2.length = 0;
    prev2.push(...prev);
    prev = row;
  }
  return prev[b.length] ?? max + 1;
}

function deletes(word: string, depth: number): string[] {
  let level = new Set([word]);
  const all = new Set<string>();
  for (let d = 0; d < depth; d++) {
    const next = new Set<string>();
    for (const w of level) {
      for (let i = 0; i < w.length; i++) next.add(w.slice(0, i) + w.slice(i + 1));
    }
    for (const w of next) all.add(w);
    level = next;
  }
  return [...all];
}

const maxEdits = (word: string): number => (word.length >= 9 ? 2 : 1);

function buildSpell(words: ReadonlySet<string>, known: ReadonlySet<string>): SpellIndex {
  const index = new Map<string, string[]>();
  const vocab = [...words].filter((w) => w.length >= 5 && /^\p{L}+$/u.test(w));
  for (const w of vocab) {
    for (const d of [w, ...deletes(w, maxEdits(w))]) {
      const list = index.get(d) ?? [];
      list.push(w);
      index.set(d, list);
    }
  }
  const fix = (word: string): string | null => {
    if (word.length < 5 || words.has(word) || known.has(word) || !/^\p{L}+$/u.test(word)) {
      return null;
    }
    const found = new Set<string>();
    for (const d of [word, ...deletes(word, maxEdits(word))]) {
      for (const w of index.get(d) ?? []) {
        if (w[0] === word[0] && editDistance(word, w, maxEdits(word)) <= maxEdits(word)) {
          found.add(w);
        }
      }
    }
    const [only] = found;
    return found.size === 1 && only !== undefined ? only : null;
  };
  return { fix };
}

export interface LexiconOptions {
  readonly normalize?: (s: string) => string;
  /** Words that are never corrected, such as common English. */
  readonly known?: ReadonlySet<string>;
}

export function buildLexicon(
  titleRows: readonly TitleRow[],
  placeRows: readonly PlaceRow[],
  options: LexiconOptions = {},
): StartLexicon {
  const normalize = options.normalize ?? plainNormalize;
  const t = buildTitles(titleRows, normalize);
  const p = buildPlaces(placeRows);
  const titleWords = new Set<string>();
  for (const key of t.titles.keys()) for (const w of key.split(' ')) titleWords.add(w);
  const words = new Set(titleWords);
  for (const key of p.places.keys()) for (const w of key.split(' ')) words.add(w);
  const states = new Map(Object.entries(US_STATES).map(([code, name]) => [name, `US-${code}`]));
  return {
    normalize,
    titles: t.titles,
    titleMaxWords: t.maxWords,
    places: p.places,
    placeMaxWords: p.maxWords,
    titleWords,
    states,
    spell: buildSpell(words, options.known ?? COMMON_WORDS),
  };
}
