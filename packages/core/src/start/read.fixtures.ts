/** A small lexicon for the reader's tests (T-866). The real lists come from the catalogue. */
import { buildLexicon, type PlaceRow, type StartLexicon, type TitleRow } from './lexicon.js';
import { EMPTY_START_STATE } from './state.js';
import { applyReadChanges, readByRules } from './read.js';

/** A stable uuid for a test name (fnv-1a twice, so it is wide enough not to repeat). */
export function uuidFor(name: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (const ch of name) {
    a = Math.imul(a ^ ch.charCodeAt(0), 0x01000193) >>> 0;
    b = Math.imul(b + ch.charCodeAt(0), 0x85ebca6b) >>> 0;
  }
  const hex = (n: number): string => n.toString(16).padStart(8, '0');
  return `${hex(a)}-0000-4000-8000-0000${hex(b)}`;
}

export const idOf = (name: string): string => uuidFor(`t:${name.toLowerCase()}`);
export const placeId = (name: string, region: string): string =>
  uuidFor(`p:${name.toLowerCase()}:${region}`);
const title = (name: string, canonicalTitle?: string): TitleRow => ({
  id: idOf(name),
  title: name,
  canonicalTitle: canonicalTitle ?? null,
});

export const TITLES: readonly TitleRow[] = [
  title('Software Engineer'),
  title('Senior Software Engineer'),
  title('Software Developer', 'Software Engineer'),
  title('Backend Engineer'),
  title('Frontend Engineer'),
  title('Mobile Engineer'),
  title('Data Scientist'),
  title('Data Entry Clerk'),
  title('Product Manager'),
  title('Engineering Manager'),
  title('Senior Engineering Manager'),
  title('Registered Nurse'),
  title('Nurse'),
  title('Welder'),
  title('Accountant'),
  title('Account Executive'),
  title('Truck Driver'),
  title('Sales Representative'),
  title('Hearing Aid Specialist'),
];

const place = (
  name: string,
  region: string,
  population: number,
  altNames: string[] = [],
): PlaceRow => ({
  id: placeId(name, region),
  name,
  asciiName: name,
  region,
  country: 'US',
  population,
  altNames,
});

export const PLACES: readonly PlaceRow[] = [
  place('Austin', 'US-TX', 960_000),
  place('Houston', 'US-TX', 2_300_000),
  place('Springfield', 'US-IL', 116_000),
  place('Springfield', 'US-MO', 169_000),
  place('Springfield', 'US-MA', 153_000),
  place('Jackson', 'US-MS', 150_000),
  place('Mobile', 'US-AL', 190_000),
  place('Reading', 'US-PA', 95_000),
  place('Portland', 'US-OR', 650_000),
  place('Portland', 'US-ME', 68_000),
  place('Los Angeles', 'US-CA', 3_900_000),
  place('San Francisco', 'US-CA', 870_000),
  place('New York', 'US-NY', 8_800_000),
  place('Washington', 'US-DC', 690_000),
  place('Seattle', 'US-WA', 750_000),
  place('Atlanta', 'US-GA', 500_000),
];

export function testLexicon(): StartLexicon {
  return buildLexicon(TITLES, PLACES);
}

/** Reads a message from nothing and returns the facts as plain values, for short tests. */
export function factsOf(text: string, lex: StartLexicon = testLexicon()) {
  const result = readByRules(text, lex, EMPTY_START_STATE);
  return { result, state: applyReadChanges(EMPTY_START_STATE, result.changes) };
}
