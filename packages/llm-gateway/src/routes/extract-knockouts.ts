/**
 * Knockout extraction from public job text (T-306 section 5.2). Inputs are S0 and responses are
 * shared across users (TM-LLM-05); the posting is untrusted (TM-LLM-01). Callers never trust the
 * quotes: packages/core validates them against the posting and adds the deterministic detector.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const KnockoutKind = z.enum([
  'citizenship',
  'clearance',
  'licence',
  'on_site',
  'no_sponsorship',
  'other',
]);

export const ExtractKnockoutsOutput = z.strictObject({
  knockouts: z
    .array(
      z.strictObject({
        kind: KnockoutKind,
        quote: z.string().min(3).max(400),
        detail: z.string().max(120).nullable(),
        required: z.boolean(),
      }),
    )
    .max(20),
});
export type ExtractKnockoutsOutput = z.infer<typeof ExtractKnockoutsOutput>;

export const extractKnockouts = defineLlmRoute({
  name: 'extractKnockouts',
  prompt: loadPrompt('extract-knockouts'),
  fields: {
    title: { schema: z.string().min(1).max(300), source: { column: 'jobs.title' } },
    description: {
      schema: z.string().min(1).max(60_000),
      source: { column: 'jobs.description_text' },
    },
  },
  output: ExtractKnockoutsOutput,
  cache: 'shared',
  injectionSet: 'extract-knockouts.json',
});
