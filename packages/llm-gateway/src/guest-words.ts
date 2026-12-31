/**
 * The words of a visitor's message that a model may read (T-863 section 3). The S3 screen misses some
 * phrasings, so the whole message is never sent: the caller picks words it can place (next to a
 * title, a place, pay or a level, or in a work vocabulary) and hands them over here. The value is
 * marked, and a guest message route accepts nothing else, so a string cannot take its place.
 */
import * as z from 'zod/v4';
import type { FieldSpec } from './route.js';

/** At most this many words, each this long: enough for "senior nurse in Boston, nights". */
export const GUEST_WORDS = { maxWords: 40, maxLength: 40 } as const;

declare const marked: unique symbol;
export type GuestWords = readonly string[] & { readonly [marked]: true };

const issued = new WeakSet<object>();

/** One word: letters and digits with the marks that titles, places and pay use. */
const WORD = /^[\p{L}\p{M}\p{N}$€£+#&.,'’/%-]+$/u;

/**
 * Marks the picked words. `placed` are the words that the caller's vocabulary recognised, in the order
 * of the message; T-866 owns the picking. Throws rather than cutting, so a mistake shows.
 */
export function selectGuestWords(placed: readonly string[]): GuestWords {
  if (placed.length > GUEST_WORDS.maxWords) throw new RangeError('too many words');
  for (const w of placed)
    if (w.length > GUEST_WORDS.maxLength || !WORD.test(w)) throw new RangeError('not one word');
  const words = Object.freeze([...placed]);
  issued.add(words);
  return words as GuestWords;
}

/** The input field for them: `fields: { words: guestWordsField('what the visitor looks for') }`. */
export function guestWordsField(what: string): FieldSpec {
  return {
    schema: z.custom<GuestWords>((v) => typeof v === 'object' && v !== null && issued.has(v)),
    source: { guestWords: what },
  };
}
