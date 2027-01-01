/**
 * Naming the job a visitor describes (T-866 D6, docs/design/T-866.md). The input is a short list of
 * words, never the message: each is an entry of a list we wrote (`selectGuestWords`, called in one
 * file of the API). The output is only a proposal. Code looks every name up in the title catalogue,
 * checks that the pointed-at words spell it, and shows only the catalogue's own title, so the model
 * can neither add nor remove a fact alone.
 *
 * The words are the visitor's own and untrusted, so the route names an injection set and is never
 * cached (T-863 D6).
 */
import * as z from 'zod/v4';
import { guestWordsField } from '../guest-words.js';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const ReadStartMessageOutput = z.strictObject({
  titles: z
    .array(
      z.strictObject({
        /** A common US job title, without a level. */
        name: z.string().min(2).max(60),
        /** Positions in `words`, at most 40 of them. */
        from: z.array(z.number().int().min(0).max(39)).min(1).max(6),
        /** False: the person does not want this one. */
        wanted: z.boolean(),
      }),
    )
    .max(5),
});
export type ReadStartMessageOutput = z.infer<typeof ReadStartMessageOutput>;

export const readStartMessage = defineLlmRoute({
  name: 'readStartMessage',
  prompt: loadPrompt('read-start-message'),
  guest: 'message',
  fields: { words: guestWordsField('words a visitor used for the work they look for') },
  output: ReadStartMessageOutput,
  cache: 'none',
  injectionSet: 'read-start-message.json',
});
