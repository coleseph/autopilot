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

export interface WhereRead {
  readonly places: PlaceRow[];
  readonly states: string[];
  readonly dropPlaces: string[];
  readonly dropStates: string[];
  readonly choices: ChoiceList;
  readonly from: number[];
}
type ChoiceList = ReadChoice[];

interface Hint {
  readonly region: string;
  readonly used: readonly Token[];
}

/** A state straight after a city: "TX", ", TX", ", Texas". */
function stateHint(tokens: readonly Token[], at: number, lex: StartLexicon): Hint | null {
  let j = at;
  const comma = tokens[j]?.raw === ',';
  if (comma) j++;
  for (const n of [3, 2, 1]) {
    const win = windowAt(tokens, j, n);
    if (win === null) continue;
    const key = foldPlace(words(win));
    if (n === 1 && key.length === 2) {
      const first = win[0];
      const code = key.toUpperCase();
      const clear = !WORD_CODES.has(key) || comma || first?.raw === code;
      if (CODES.has(code) && clear) return { region: `US-${code}`, used: win };
    } else if (n > 1 || key.length > 2) {
      const region = lex.states.get(key);
      if (region !== undefined) return { region, used: win };
    }
  }
  return null;
}

const label = (p: PlaceRow): string => `${p.name}, ${p.region?.slice(3) ?? 'US'}`;

/** Several places of one name: the much larger one, or a choice. */
function pickPlace(cands: readonly PlaceRow[]): PlaceRow | readonly PlaceRow[] {
  const sorted = [...cands].sort((a, b) => b.population - a.population);
  const [first, second] = sorted;
  if (first === undefined) return [];
  if (second === undefined || first.population >= 5 * second.population) return first;
  return sorted.slice(0, 3);
}

function needsLead(win: readonly Token[], key: string, lex: StartLexicon): boolean {
  if (win.length !== 1) return false;
  return lex.titleWords.has(stem(key)) || COMMON_WORDS.has(key) || key === 'la';
}

function placeAt(
  tokens: readonly Token[],
  i: number,
  lex: StartLexicon,
): {
  win: readonly Token[];
  key: string;
  cands: readonly PlaceRow[] | null;
  state: string | null;
} | null {
  for (let n = lex.placeMaxWords; n >= 1; n--) {
    const win = windowAt(tokens, i, n);
    if (win === null) continue;
    const key = foldPlace(words(win));
    const cands = lex.places.get(key) ?? null;
    const state = lex.states.get(key) ?? null;
    if (state !== null && key !== 'new york' && (cands === null || n === 1)) {
      return { win, key, cands: null, state };
    }
    if (cands !== null) return { win, key, cands, state: null };
  }
  return null;
}

export function readPlaces(tokens: Token[], lex: StartLexicon): WhereRead {
  const out = {
    places: [] as PlaceRow[],
    states: [] as string[],
    dropPlaces: [] as string[],
    dropStates: [] as string[],
    choices: [] as ChoiceList,
    from: [] as number[],
  };
  for (let i = 0; i < tokens.length; i++) {
    const hit = placeAt(tokens, i, lex);
    if (hit === null) continue;
    const { win, key } = hit;
    const lead = PLACE_LEADS.has(tokens[i - 1]?.w ?? '');
    const neg = win[0]?.neg === true;
    if (hit.state !== null) {
      mark(win);
      out.from.push(...win.map((t) => t.index));
      (neg ? out.dropStates : out.states).push(hit.state);
      continue;
    }
    const cands = hit.cands ?? [];
    const hint = stateHint(tokens, i + win.length, lex);
    const inState = hint === null ? [] : cands.filter((p) => p.region === hint.region);
    if (needsLead(win, key, lex) && !lead && inState.length === 0) continue;
    const pool = inState.length > 0 ? inState : cands;
    const picked = pickPlace(pool);
    mark(win);
    out.from.push(...win.map((t) => t.index));
    if (inState.length > 0 && hint !== null) out.from.push(...mark(hint.used));
    if (Array.isArray(picked)) {
      const options = (picked as readonly PlaceRow[]).map((p) => ({ id: p.id, name: label(p) }));
      if (!neg && out.choices.length === 0) {
        out.choices.push({ fact: 'where', name: pool[0]?.name ?? key, options });
      }
    } else if (neg) out.dropPlaces.push((picked as PlaceRow).id);
    else out.places.push(picked as PlaceRow);
    i += win.length - 1;
  }
  return out;
}
