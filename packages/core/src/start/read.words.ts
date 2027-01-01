/**
 * The three word lists that decide what a model may be sent from a visitor's message (T-866 D2 and
 * D5). Every word that leaves is an entry of a list written here or built from the title catalogue.
 * No word is sent as the visitor typed it: it is sent as it stands in the list, and only when the
 * word as typed is itself on the list.
 *
 * Reading these lists once, whole, is part of the review that D5 asks for (the list is in the pull
 * request, sorted). Adding a word changes the review, so each list is a plain array.
 */
import { SCREEN_LIST_WORDS } from './screen.lists.js';
import { CONNECTIVES, FORBIDDEN_EXTRA, WEAK_WORDS, WORK_EXTRA } from './read.words.data.js';
import { stem } from './lexicon.js';
import type { StartLexicon } from './lexicon.js';

/** Joining words of the screen's phrases ("in recovery", "on the spectrum"): not forbidden alone. */
const PHRASE_GLUE: ReadonlySet<string> = new Set([
  'a',
  'an',
  'the',
  'of',
  'in',
  'on',
  'at',
  'to',
  'for',
  'with',
  'from',
  'and',
  'or',
  'not',
  'no',
  'is',
  'am',
  'my',
]);

const LETTERS = /^\p{L}{2,40}$/u;
/** Two-letter words of work that are not common words. */
const SHORT_OK: ReadonlySet<string> = new Set(['hr', 'qa', 'ux', 'ui', 'pm', 'ai', 'ml']);

export interface WordLists {
  readonly work: ReadonlySet<string>;
  readonly weak: ReadonlySet<string>;
  readonly connectives: ReadonlySet<string>;
  /** True when the word, its stem or its plural is forbidden. */
  readonly forbidden: (word: string) => boolean;
}

export function buildWordLists(lex: Pick<StartLexicon, 'titleWords'>): WordLists {
  const banned = new Set(
    [...SCREEN_LIST_WORDS, ...FORBIDDEN_EXTRA].filter((w) => !PHRASE_GLUE.has(w)),
  );
  const bannedStems = new Set([...banned].map(stem));
  const forbidden = (word: string): boolean => {
    const w = word.toLowerCase();
    return banned.has(w) || bannedStems.has(w) || bannedStems.has(stem(w));
  };
  const work = new Set<string>();
  const add = (w: string): void => {
    if (!LETTERS.test(w) || (w.length === 2 && !SHORT_OK.has(w)) || forbidden(w)) return;
    work.add(w);
  };
  for (const w of lex.titleWords) add(w);
  for (const w of WORK_EXTRA) add(w);
  return {
    work,
    weak: new Set(WEAK_WORDS),
    connectives: new Set(CONNECTIVES),
    forbidden,
  };
}
