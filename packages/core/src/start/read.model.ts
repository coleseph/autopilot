/**
 * The part of reading a visitor's message that touches a model (T-866 D4, D5, D6), as pure
 * functions: when to call, which words may leave, and what to do with the answer. The model can
 * neither add nor remove a fact alone: a title becomes a fact only when its words are words that the
 * visitor typed and that were sent, and only the catalogue's own spelling is ever shown.
 */
import type { StartState } from '@autopilot/contracts';
import { LADDER_WORDS, NEGATORS } from './lexicon.data.js';
import { stem, stemKey, type StartLexicon, type TitleEntry } from './lexicon.js';
import type { ReadChange, ReadChoice, ReadResult, UnreadWord } from './read.js';
import type { WordLists } from './read.words.js';

/** At most this many words are sent; the gateway enforces the same number. */
export const MAX_SENT_WORDS = 40;

const NEGATING = new Set(['not', 'no', 'without', 'except', 'instead']);
const CHANGE_MIND = /\b(?:instead|actually|not)\b/iu;
/** Words of a title that are not content: they never have to be pointed at. */
const FILLER = new Set(['of', 'and', 'the', 'a', 'an', 'for', 'to', 'in', 'at', 'with', '&']);

/** The word as it stands in the lists, or null: only a word that is itself on a list goes. */
function entryOf(word: string, lists: WordLists): string | null {
  const w = word.toLowerCase();
  if (!/^\p{L}{2,40}$/u.test(w)) return null;
  if (lists.connectives.has(w)) return w;
  return lists.work.has(w) && !lists.forbidden(w) ? w : null;
}

/** The words to send, in the order of the message, at most 40. Places, pay and numbers are not words of the lists. */
export function pickModelWords(unread: readonly UnreadWord[], lists: WordLists): string[] {
  const out: string[] = [];
  for (const u of unread) {
    if (out.length >= MAX_SENT_WORDS) break;
    const entry = entryOf(u.word, lists);
    if (entry !== null) out.push(entry);
  }
  return out;
}

/** D4: the rules found no title and no title choice, and an unread Work word may name one. */
export function shouldCallModel(
  result: ReadResult,
  state: StartState,
  text: string,
  lists: WordLists,
): boolean {
  if (result.changes.some((c) => c.key === 'titles')) return false;
  if (result.choices.some((c) => c.fact === 'titles')) return false;
  const named = result.unread.some((u) => {
    const w = u.word.toLowerCase();
    return lists.work.has(w) && !lists.weak.has(w) && !lists.forbidden(w);
  });
  if (!named) return false;
  return state.facts.titles === undefined || CHANGE_MIND.test(text);
}

export interface ModelTitle {
  readonly name: string;
  readonly from: readonly number[];
  readonly wanted: boolean;
}

export interface ModelRead {
  readonly changes: readonly ReadChange[];
  /** At most one: our best guess when the model's title was not in the visitor's words. */
  readonly choice: ReadChoice | null;
}

const NOTHING: ModelRead = { changes: [], choice: null };

const contentWords = (name: string, lex: StartLexicon): string[] =>
  lex
    .normalize(name)
    .split(' ')
    .filter((w) => w !== '' && !FILLER.has(w) && !LADDER_WORDS.has(w));

/** "Weld" gives "Welder": the same stem, or a four-letter start of a word that is at most 3 letters longer. */
const root = (w: string): string => stem(w).replace(/(?:ing|er|or|ist|ian)$/u, '');

function sameWord(a: string, b: string): boolean {
  const x = stem(a);
  const y = stem(b);
  if (x === y || (root(a).length >= 4 && root(a) === root(b))) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && long.length - short.length <= 3 && long.startsWith(short);
}

/** Looks the name up with the catalogue's own folding, then once with a repaired word. */
function lookup(name: string, lex: StartLexicon): TitleEntry | null {
  const words = lex.normalize(name).split(' ').filter(Boolean);
  const exact = lex.titles.get(stemKey(words));
  if (exact !== undefined) return exact;
  const fixed = words.map((w) => lex.spell.fix(w) ?? w);
  return lex.titles.get(stemKey(fixed)) ?? null;
}

/** Where the pointed words stand in the list that was sent, and which of them are not connectives. */
function pointed(from: readonly number[], sent: readonly string[], lists: WordLists): string[] {
  const out: string[] = [];
  for (const p of from) {
    const w = sent[p];
    if (w !== undefined && !lists.connectives.has(w)) out.push(w);
  }
  return out;
}

const negatedBefore = (from: readonly number[], sent: readonly string[]): boolean => {
  const first = Math.min(...from);
  return sent.slice(0, first).some((w) => NEGATING.has(w) || NEGATORS.has(w));
};

/** Every content word of the title matches a pointed word. */
const covered = (entryWords: readonly string[], words: readonly string[]): boolean =>
  entryWords.length > 0 && entryWords.every((cw) => words.some((w) => sameWord(cw, w)));

interface Verdict {
  readonly add?: string;
  readonly drop?: string;
  readonly guess?: TitleEntry;
}

/** The checks of D6 for one proposed title. */
function judge(
  t: ModelTitle,
  sent: readonly string[],
  lex: StartLexicon,
  lists: WordLists,
  have: readonly string[],
): Verdict {
  const from = t.from.filter((p) => Number.isInteger(p) && p >= 0 && p < sent.length);
  const words = pointed(from, sent, lists);
  const entry = words.length > 0 ? lookup(t.name, lex) : null;
  if (entry === null) return {};
  const mine = contentWords(entry.name, lex);
  if (t.wanted) return covered(mine, words) ? { add: entry.id } : { guess: entry };
  const shares = mine.some((cw) => words.some((w) => sameWord(cw, w)));
  return have.includes(entry.id) && shares && negatedBefore(from, sent) ? { drop: entry.id } : {};
}

/**
 * D6. `sent` is the list of words that was handed over, so a position means the same thing here
 * and there. The model's name is thrown away: the entry is the catalogue's own.
 */
export function resolveModelTitles(
  proposed: readonly ModelTitle[],
  sent: readonly string[],
  lex: StartLexicon,
  lists: WordLists,
  state: StartState,
): ModelRead {
  const have = state.facts.titles?.value ?? [];
  const verdicts = proposed.map((t) => judge(t, sent, lex, lists, have));
  const add = verdicts.flatMap((v) => (v.add === undefined ? [] : [v.add]));
  const drop = new Set(verdicts.flatMap((v) => (v.drop === undefined ? [] : [v.drop])));
  const changes = titleChange(have, add, drop);
  const choice = choiceOf(verdicts.find((v) => v.guess !== undefined)?.guess, [...have, ...add]);
  return changes.length === 0 && choice === null ? NOTHING : { changes, choice };
}

function titleChange(
  have: readonly string[],
  add: readonly string[],
  drop: ReadonlySet<string>,
): ReadChange[] {
  const next = [...new Set([...have, ...add])].filter((id) => !drop.has(id)).slice(-5);
  const same = next.length === have.length && next.every((id, i) => id === have[i]);
  return same ? [] : [{ key: 'titles', value: next.length > 0 ? next : null, from: [] }];
}

/** Our guess is offered as a choice, unless it is a fact already. */
function choiceOf(guess: TitleEntry | undefined, facts: readonly string[]): ReadChoice | null {
  if (guess === undefined || facts.includes(guess.id)) return null;
  return { fact: 'titles', name: guess.name, options: [{ id: guess.id, name: guess.name }] };
}
