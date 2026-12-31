/**
 * Match rerank (T-309 part 3, doc 04 section 10, docs/design/T-309.md step 5). Sonnet 5.5 at low
 * effort scores the top 20 pre-rerank matches of one profile and writes one reason per job.
 *
 * Inputs: the seeker's target titles and skill names (S1, no contact data, no S2/S3) and the jobs'
 * titles and parsed requirements (S0, untrusted public text, TM-LLM-01). The worker stores each
 * answer (T-979), so there is no gateway cache. Callers drop unknown or repeated refs; the schema bounds `fit` to 0..1.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

/** The worker reranks at most this many jobs per profile run. */
export const RERANK_TOP_N = 20;

export const RerankMatchesOutput = z.strictObject({
  results: z
    .array(
      z.strictObject({
        ref: z.string().regex(/^j[0-9]{1,2}$/),
        fit: z.number().min(0).max(1),
        reason: z.string().min(1).max(200),
      }),
    )
    .max(RERANK_TOP_N),
});
export type RerankMatchesOutput = z.infer<typeof RerankMatchesOutput>;

export const rerankMatches = defineLlmRoute({
  name: 'rerankMatches',
  prompt: loadPrompt('rerank-matches'),
  fields: {
    seeker: {
      schema: z.string().min(1).max(4_000),
      source: {
        derived: 'profile target title names and skill names (profile_titles, skills)',
        cls: 'S1',
        // Skill names can come from an imported resume, which is untrusted text.
        untrusted: true,
      },
    },
    jobs: {
      schema: z.string().min(1).max(40_000),
      source: {
        derived: 'lines "ref | jobs.title | job_requirements.text" for the top 20 matches',
        cls: 'S0',
        untrusted: true,
      },
    },
  },
  output: RerankMatchesOutput,
  // T-979: the worker stores the answers per job, so a per-user prompt cache would only ever miss.
  cache: 'none',
  injectionSet: 'rerank-matches.json',
});
