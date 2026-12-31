/**
 * Reading one described experience (T-741 D5, docs/design/T-741.md). The input is the person's own
 * words after the S3 screen: the story they typed, and later the answer to the one question. The
 * label they pressed is NOT sent (the model has no say in whether something was a job). The output
 * is only a proposal: packages/core `validateNote` locates every quote in the words, drops a value
 * whose quote is not there and replaces a sentence that adds a number, a tool or scope with the
 * person's own words. The model never writes the question; code chooses it.
 *
 * The words are the user's own S2 data and untrusted (a pasted text can carry injected
 * instructions), so the route names an injection set and is never cached (TM-LLM-05).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

const Quote = z.string().min(1).max(600);

const NoteDate = z.strictObject({
  year: z.number().int().min(1950).max(2100),
  month: z.number().int().min(1).max(12).nullable(),
  quote: Quote,
});

export const NoteFact = z.strictObject({
  text: z.string().min(3).max(500),
  quote: Quote,
  about: z.enum(['did', 'result']),
  metric: z.strictObject({ value: z.number(), unit: z.string().max(20) }).nullable(),
  tools: z.array(z.string().min(1).max(60)).max(20),
});

export const ReadExperienceNoteOutput = z.strictObject({
  title: z.strictObject({ text: z.string().min(1).max(200), quote: Quote }).nullable(),
  organisation: z.strictObject({ text: z.string().min(1).max(200), quote: Quote }).nullable(),
  start: NoteDate.nullable(),
  end: z.union([NoteDate, z.literal('present')]).nullable(),
  facts: z.array(NoteFact).max(8),
});
export type ReadExperienceNoteOutput = z.infer<typeof ReadExperienceNoteOutput>;

export const readExperienceNote = defineLlmRoute({
  name: 'readExperienceNote',
  prompt: loadPrompt('read-experience-note'),
  fields: {
    words: {
      schema: z.string().min(1).max(2_000),
      source: { column: 'experience_notes.enc_text' },
    },
  },
  output: ReadExperienceNoteOutput,
  cache: 'none',
  injectionSet: 'read-experience-note.json',
});
