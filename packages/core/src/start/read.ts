/**
 * The rules that read what a visitor typed into facts (T-866 D3). A pure function: no clock, no
 * I/O and no model. The text it takes has been through `screenStartText`; it never leaves this
 * call, and nothing here logs it.
 */
import type { StartState } from '@autopilot/contracts';
import { removeFact, setFact } from './state.js';
import { assemble, answerOpenQuestion, type ReadChange } from './read.assemble.js';
import { readEligibility } from './read.eligibility.js';
import type { StartLexicon } from './lexicon.js';
import { readPay } from './read.pay.js';
import { markNegation, markRange, tokenize, type Token } from './read.tokens.js';
import { readLevel, readTitles, readWorkTypes, repairTypos, type TitleHit } from './read.titles.js';
import { readModes, readPlaces, type ReadChoice } from './read.where.js';

export type { ReadChange } from './read.assemble.js';
export type { ReadChoice } from './read.where.js';

export interface UnreadWord {
  /** Token position in the message. */
  readonly pos: number;
  readonly word: string;
}

export interface ReadResult {
  readonly changes: readonly ReadChange[];
  readonly unread: readonly UnreadWord[];
  readonly choices: readonly ReadChoice[];
}

const NOTHING: ReadResult = { changes: [], unread: [], choices: [] };

function readAll(text: string, lex: StartLexicon, answering: boolean) {
  const tokens = tokenize(text);
  markNegation(tokens);
  const pay = readPay(text);
  const payFrom = pay.ranges.flatMap(([a, b]) => markRange(tokens, a, b));
  const elig = readEligibility(text);
  const eligFrom = elig.ranges.flatMap(([a, b]) => markRange(tokens, a, b));
  const workTypes = readWorkTypes(tokens);
  const modes = readModes(tokens);
  let titles: TitleHit[] = readTitles(tokens, lex);
  let where = readPlaces(tokens, lex, answering);
  if (repairTypos(tokens, lex)) {
    titles = [...titles, ...readTitles(tokens, lex)];
    where = mergeWhere(where, readPlaces(tokens, lex, answering));
  }
  const level = readLevel(tokens, titles, text);
  return { tokens, pay: pay.pay, payFrom, elig, eligFrom, workTypes, modes, titles, where, level };
}

function mergeWhere(
  a: ReturnType<typeof readPlaces>,
  b: ReturnType<typeof readPlaces>,
): ReturnType<typeof readPlaces> {
  return {
    places: [...a.places, ...b.places],
    states: [...a.states, ...b.states],
    dropPlaces: [...a.dropPlaces, ...b.dropPlaces],
    dropStates: [...a.dropStates, ...b.dropStates],
    choices: [...a.choices, ...b.choices].slice(0, 1),
    from: [...a.from, ...b.from],
  };
}

const unreadOf = (tokens: readonly Token[]): UnreadWord[] =>
  tokens.filter((t) => !t.used).map((t) => ({ pos: t.index, word: t.raw }));

export function readByRules(text: string, lex: StartLexicon, state: StartState): ReadResult {
  const answer = answerOpenQuestion(text, state);
  if (answer !== null) return { ...NOTHING, changes: [answer] };
  const r = readAll(text, lex, state.asked.at(-1) === 'where' && !state.facts.where);
  const changes = assemble(r, state);
  return { changes, unread: unreadOf(r.tokens), choices: r.where.choices };
}

/** Facts from a message come as said and unconfirmed: the panel shows every one of them. */
export function applyReadChanges(state: StartState, changes: readonly ReadChange[]): StartState {
  let next = state;
  for (const c of changes) {
    next =
      c.value === null
        ? removeFact(next, c.key)
        : setFact(next, c.key, { value: c.value, origin: 'said', confirmed: false } as never);
  }
  return next;
}
