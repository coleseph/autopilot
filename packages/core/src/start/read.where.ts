/** Readers 4 and 6 of T-866 D3: work mode, places and states. */
import { US_STATE_CODES } from '@autopilot/contracts';
import { foldPlace } from '../jobs/locations.js';
import { COMMON_WORDS, MODE_PHRASES, PLACE_LEADS, type Mode } from './lexicon.data.js';
import { stem, type PlaceRow, type StartLexicon } from './lexicon.js';
import { windowAt, words, type Token } from './read.tokens.js';

export interface ReadChoice {
  readonly fact: 'titles' | 'where';
  /** The catalogue's own spelling of what was meant, for the question. */
  readonly name: string;
  readonly options: readonly { readonly id: string; readonly name: string }[];
}

const mark = (ts: readonly Token[]): number[] =>
  ts.map((t) => {
    t.used = true;
    return t.index;
  });

export interface ModeRead {
  readonly said: Mode[];
  readonly negated: Mode[];
  readonly anywhere: boolean;
  readonly from: number[];
}

export function readModes(tokens: Token[]): ModeRead {
  const said = new Set<Mode>();
  const negated = new Set<Mode>();
  const from: number[] = [];
  let anywhere = false;
  for (let i = 0; i < tokens.length; i++) {
    for (const n of [3, 2, 1]) {
      const win = windowAt(tokens, i, n);
      if (win === null) continue;
      const key = words(win);
      const mode = MODE_PHRASES[key];
      if (mode === undefined && key !== 'anywhere') continue;
      if (mode === undefined) anywhere = true;
      else (win[0]?.neg === true ? negated : said).add(mode);
      from.push(...mark(win));
      break;
    }
  }
  return { said: [...said], negated: [...negated], anywhere, from };
}

/** Two-letter words that are also state codes: a code only when capitals or a comma say so. */
const WORD_CODES: ReadonlySet<string> = new Set([
  'in',
  'or',
  'me',
  'hi',
  'ok',
  'oh',
  'la',
  'ma',
  'pa',
  'id',
  'al',
  'de',
  'co',
  'mi',
  'md',
]);
const CODES: ReadonlySet<string> = new Set(US_STATE_CODES);

interface Hint {
  readonly region: string;
  readonly used: readonly Token[];
}

/** A two-letter code: "TX", or ", TX". A word-code needs capitals or a comma. */
function codeHint(win: readonly Token[], comma: boolean): Hint | null {
  const key = foldPlace(words(win));
  const code = key.toUpperCase();
  const clear = !WORD_CODES.has(key) || comma || win[0]?.raw === code;
  return CODES.has(code) && clear ? { region: `US-${code}`, used: win } : null;
}

/** A state straight after a city: "TX", ", TX", ", Texas". */
function stateHint(tokens: readonly Token[], at: number, lex: StartLexicon): Hint | null {
  const comma = tokens[at]?.raw === ',';
  const j = comma ? at + 1 : at;
  const one = windowAt(tokens, j, 1);
  if (one !== null && foldPlace(words(one)).length === 2) return codeHint(one, comma);
  for (const n of [3, 2, 1]) {
    const win = windowAt(tokens, j, n);
    const region = win === null ? undefined : lex.states.get(foldPlace(words(win)));
    if (win !== null && region !== undefined) return { region, used: win };
  }
  return null;
}

const label = (p: PlaceRow): string => `${p.name}, ${p.region?.slice(3) ?? 'US'}`;

type Picked = { readonly one: PlaceRow } | { readonly many: readonly PlaceRow[] };

/** Several places of one name: the much larger one, or a choice. */
function pickPlace(cands: readonly PlaceRow[]): Picked {
  const sorted = [...cands].sort((a, b) => b.population - a.population);
  const [first, second] = sorted;
  if (first !== undefined && (second === undefined || first.population >= 5 * second.population)) {
    return { one: first };
  }
  return { many: sorted.slice(0, 3) };
}

/** A one-word place that is also a work word or a title word needs "in", "near" or a state. */
function needsLead(win: readonly Token[], key: string, lex: StartLexicon): boolean {
  if (win.length !== 1) return false;
  return lex.titleWords.has(stem(key)) || COMMON_WORDS.has(key) || key === 'la';
}

interface Found {
  readonly win: readonly Token[];
  readonly key: string;
  readonly cands: readonly PlaceRow[];
  readonly state: string | null;
}

function placeAt(tokens: readonly Token[], i: number, lex: StartLexicon): Found | null {
  for (let n = lex.placeMaxWords; n >= 1; n--) {
    const win = windowAt(tokens, i, n);
    if (win === null) continue;
    const key = foldPlace(words(win));
    const cands = lex.places.get(key) ?? [];
    const state = lex.states.get(key) ?? null;
    // "Texas" is the state, "New York" the city; the longer name wins before this is asked.
    if (state !== null && key !== 'new york' && (cands.length === 0 || n === 1)) {
      return { win, key, cands: [], state };
    }
    if (cands.length > 0) return { win, key, cands, state: null };
  }
  return null;
}

type Out = {
  places: PlaceRow[];
  states: string[];
  dropPlaces: string[];
  dropStates: string[];
  choices: ReadChoice[];
  from: number[];
};

const take = (out: Out, win: readonly Token[]): void => {
  out.from.push(...mark(win));
};

function recordPlace(out: Out, picked: Picked, neg: boolean, pool: readonly PlaceRow[]): void {
  if ('one' in picked) {
    if (neg) out.dropPlaces.push(picked.one.id);
    else out.places.push(picked.one);
    return;
  }
  if (neg || out.choices.length > 0) return;
  const options = picked.many.map((p) => ({ id: p.id, name: label(p) }));
  out.choices.push({ fact: 'where', name: pool[0]?.name ?? '', options });
}

/** The candidates in the state that follows the city, when one does. */
function inStateOf(hint: Hint | null, cands: readonly PlaceRow[]): readonly PlaceRow[] {
  return hint === null ? [] : cands.filter((p) => p.region === hint.region);
}

/** A city, with the state that follows it when there is one. */
function readCityAt(tokens: readonly Token[], i: number, hit: Found, lex: StartLexicon, out: Out) {
  const hint = stateHint(tokens, i + hit.win.length, lex);
  const inState = inStateOf(hint, hit.cands);
  const lead = PLACE_LEADS.has(tokens[i - 1]?.w ?? '');
  if (needsLead(hit.win, hit.key, lex) && !lead && inState.length === 0) return;
  take(out, hit.win);
  if (hint !== null && inState.length > 0) take(out, hint.used);
  const pool = inState.length > 0 ? inState : hit.cands;
  recordPlace(out, pickPlace(pool), hit.win[0]?.neg === true, pool);
}

function readPlaceAt(tokens: readonly Token[], i: number, lex: StartLexicon, out: Out): void {
  const hit = placeAt(tokens, i, lex);
  if (hit === null) return;
  if (hit.state === null) {
    readCityAt(tokens, i, hit, lex, out);
    return;
  }
  take(out, hit.win);
  (hit.win[0]?.neg === true ? out.dropStates : out.states).push(hit.state);
}

export type WhereRead = Out;

export function readPlaces(tokens: Token[], lex: StartLexicon): WhereRead {
  const out: Out = {
    places: [],
    states: [],
    dropPlaces: [],
    dropStates: [],
    choices: [],
    from: [],
  };
  for (let i = 0; i < tokens.length; i++) readPlaceAt(tokens, i, lex, out);
  return out;
}
