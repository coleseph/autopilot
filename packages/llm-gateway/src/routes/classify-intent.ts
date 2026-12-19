/**
 * Question intent classification (T-205, doc 04 section 7 step 4). Sonnet 5.5 at low effort picks
 * one intent from a candidate list or answers "unknown". The question label comes from a public
 * application form, so inputs are S0 and responses are shared across users; the label is still
 * untrusted (TM-LLM-01). Callers pass only standard intents as candidates: risky intents are never
 * assigned by a model (packages/intents enforces this again on the output).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const ClassifyIntentOutput = z.strictObject({
  intent: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  confidence: z.number().min(0).max(1),
});
export type ClassifyIntentOutput = z.infer<typeof ClassifyIntentOutput>;

export const classifyIntent = defineLlmRoute({
  name: 'classifyIntent',
  prompt: loadPrompt('classify-intent'),
  fields: {
    question: {
      schema: z.string().min(1).max(2_000),
      source: { derived: 'application form question label (public)', cls: 'S0', untrusted: true },
    },
    candidates: {
      schema: z.string().min(1).max(20_000),
      source: { derived: 'intent catalog lines "key: label" (packages/intents)', cls: 'S0' },
    },
  },
  output: ClassifyIntentOutput,
  cache: 'shared',
  injectionSet: 'classify-intent.json',
});
