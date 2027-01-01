/**
 * Early-career postings (T-854): internships, co-ops, graduate programmes and entry-level jobs, read
 * from the title and the text, and the mismatch of an "entry level" posting that asks for years of
 * experience. Pure and deterministic; nothing here is guessed from a person, and a posting that does
 * not say what it is gets no kind. Every pattern runs on a title or sentence cut to a fixed length
 * and on single words, so none backtracks on long input.
 */
import { employmentTypeFromTitle } from './employment.js';

export const EARLY_CAREER_KINDS = [
  'internship',
  'co_op',
  'graduate_program',
  'entry_level',
] as const;
export type EarlyCareerKind = (typeof EARLY_CAREER_KINDS)[number];

export interface EarlyCareerRead {
  /** What the posting says it is, or null when it says nothing of the kind. */
  readonly kind: EarlyCareerKind | null;
  /** The least years of experience the text asks for, or null when it names none. */
  readonly yearsAsked: number | null;
  /** True when the posting calls itself entry level (or junior) and asks for three years or more. */
  readonly askedTooMuch: boolean;
}

/** Years at or above which an "entry level" posting is labelled as asking too much. */
export const ENTRY_LEVEL_MAX_YEARS = 3;

const TITLE_MAX = 300;
const TEXT_MAX = 20_000;
const SENTENCE_MAX = 400;
const NUMBER_WORDS: Readonly<Record<string, number>> = {
  no: 0,
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const words = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9+\-/' ]/g, ' ')
    .split(/\s+/)
    .filter((w) => w !== '');

const has = (ws: readonly string[], ...phrase: string[]): boolean => {
  for (let i = 0; i + phrase.length <= ws.length; i += 1)
    if (phrase.every((p, j) => ws[i + j] === p)) return true;
  return false;
};

const hasAny = (ws: readonly string[], phrases: readonly (readonly string[])[]): boolean =>
  phrases.some((p) => has(ws, ...p));

const GRADUATE_PHRASES: readonly (readonly string[])[] = [
  ['new', 'grad'],
  ['new', 'grads'],
  ['new', 'graduate'],
  ['recent', 'grad'],
  ['recent', 'graduate'],
  ['university', 'grad'],
  ['university', 'graduate'],
  ['college', 'grad'],
  ['college', 'graduate'],
  ['graduate', 'program'],
  ['graduate', 'programme'],
  ['graduate', 'scheme'],
  ['graduate', 'trainee'],
  ['graduate', 'rotation'],
  ['graduate', 'rotational'],
  ['rotational', 'program'],
  ['rotational', 'programme'],
  ['early', 'careers'],
  ['early', 'career'],
  ['campus', 'hire'],
];
const ENTRY_TITLE_PHRASES: readonly (readonly string[])[] = [
  ['entry', 'level'],
  ['entry-level'],
  ['junior'],
  ['jr'],
];

/** The kind the title states, or null. The most specific wins: internship, co-op, programme, entry. */
function kindFromTitle(rawTitle: string): EarlyCareerKind | null {
  const title = rawTitle.slice(0, TITLE_MAX);
  if (employmentTypeFromTitle(title) === 'internship') return 'internship';
  const ws = words(title);
  if (ws.includes('co-op') || ws.includes('coop') || has(ws, 'co', 'op')) return 'co_op';
  if (hasAny(ws, GRADUATE_PHRASES)) return 'graduate_program';
  if (hasAny(ws, ENTRY_TITLE_PHRASES)) return 'entry_level';
  return null;
}

/** What the opening of the text says about itself, for a title that says nothing. */
function kindFromText(text: string): EarlyCareerKind | null {
  const ws = words(text.slice(0, 600));
  if (
    hasAny(ws, [
      ['entry', 'level', 'position'],
      ['entry', 'level', 'role'],
      ['entry-level', 'position'],
      ['entry-level', 'role'],
    ])
  )
    return 'entry_level';
  if (
    hasAny(ws, [
      ['this', 'is', 'an', 'internship'],
      ['this', 'internship'],
      ['paid', 'internship'],
    ])
  )
    return 'internship';
  if (
    hasAny(ws, [
      ['co-op', 'program'],
      ['co-op', 'position'],
      ['co-op', 'term'],
    ])
  )
    return 'co_op';
  return null;
}

const asYears = (token: string): number | null => {
  // "3", "3+", "3-5" (the least), "three".
  const lead = token.replace(/\+$/, '').split('-')[0] ?? '';
  if (/^\d{1,2}$/.test(lead)) return Number(lead);
  return Object.hasOwn(NUMBER_WORDS, lead) ? (NUMBER_WORDS[lead] ?? null) : null;
};

/** Sentences about the company itself ("we have 10 years of experience") ask nothing of the reader. */
const aboutUs = (ws: readonly string[]): boolean =>
  ws.includes('we') || ws.includes('our') || ws.includes('company') || ws.includes('since');

const YEAR_UNITS: ReadonlySet<string> = new Set(['years', 'year', 'yrs', 'yr']);

/** The largest figure in one sentence's words: a number, a year word, then "experience" soon after. */
function yearsIn(ws: readonly string[]): number | null {
  let best: number | null = null;
  for (let i = 0; i + 1 < ws.length; i += 1) {
    if (!YEAR_UNITS.has(ws[i + 1] ?? '') || !ws.slice(i + 2, i + 8).includes('experience'))
      continue;
    const n = asYears(ws[i] ?? '');
    if (n !== null && (best === null || n > best)) best = n;
  }
  return best;
}

/**
 * The least years of experience the text asks for: a number, then "year(s)", then within six words
 * "experience". The largest such figure over the sentences that address the reader.
 */
export function yearsAsked(text: string): number | null {
  let best: number | null = null;
  for (const sentence of text.slice(0, TEXT_MAX).split(/[.;\n•]/)) {
    const ws = words(sentence.slice(0, SENTENCE_MAX));
    if (aboutUs(ws)) continue;
    const n = yearsIn(ws);
    if (n !== null && (best === null || n > best)) best = n;
  }
  return best;
}

export function readEarlyCareer(posting: {
  readonly title: string;
  readonly text?: string | null | undefined;
}): EarlyCareerRead {
  const text = posting.text ?? '';
  const kind = kindFromTitle(posting.title) ?? kindFromText(text);
  const years = yearsAsked(text);
  return {
    kind,
    yearsAsked: years,
    askedTooMuch: kind === 'entry_level' && years !== null && years >= ENTRY_LEVEL_MAX_YEARS,
  };
}
