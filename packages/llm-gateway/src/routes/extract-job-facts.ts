/**
 * Combined enrichment extraction (T-713 part 1): requirements, seniority and knockouts from one
 * public posting in a single call, so a posting costs one input instead of two. Same two S0 inputs
 * and the same shared cache rules as the routes it merges (TM-LLM-05); the posting is untrusted
 * (TM-LLM-01). Both existing output schemas are reused unchanged. The route stays behind the
 * ENRICH_COMBINED_ROUTE flag until its live eval passes both old routes' gates.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { ExtractKnockoutsOutput } from './extract-knockouts.js';
import { ExtractRequirementsOutput } from './extract-requirements.js';

export const ExtractJobFactsOutput = z.strictObject({
  requirements: ExtractRequirementsOutput.shape.requirements,
  seniority: ExtractRequirementsOutput.shape.seniority,
  knockouts: ExtractKnockoutsOutput.shape.knockouts,
});
export type ExtractJobFactsOutput = z.infer<typeof ExtractJobFactsOutput>;

export const extractJobFacts = defineLlmRoute({
  name: 'extractJobFacts',
  prompt: loadPrompt('extract-job-facts'),
  fields: {
    title: { schema: z.string().min(1).max(300), source: { column: 'jobs.title' } },
    description: {
      schema: z.string().min(1).max(60_000),
      source: { column: 'jobs.description_text' },
    },
  },
  output: ExtractJobFactsOutput,
  cache: 'shared',
  injectionSet: 'extract-job-facts.json',
});
