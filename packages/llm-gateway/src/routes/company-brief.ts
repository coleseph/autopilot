/**
 * Company brief for interview prep (T-601 design §7.2, AC 2). Sonnet 5.5 at medium effort
 * summarises only the sources it is given: this posting, other recent postings by the company and
 * the company's registry row. No page is fetched for the brief. Every claim names its sources and
 * packages/core `checkBrief` drops any claim whose numbers, names or terms are not in a cited
 * source. All inputs are S0 public text, marked untrusted (TM-LLM-01), so the response may be
 * shared across users (TM-LLM-05).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const BRIEF_SOURCE_IDS = ['s1', 's2', 's3', 's4', 's5', 's6'] as const;
export const BRIEF_ROUTE_LIMITS = { postingChars: 4_000, otherChars: 1_500, claims: 8 } as const;

export const CompanyBriefOutput = z.strictObject({
  claims: z
    .array(
      z.strictObject({
        text: z.string().min(10).max(240),
        sourceIds: z.array(z.enum(BRIEF_SOURCE_IDS)).min(1).max(3),
        topic: z.enum(['product', 'team', 'stack', 'mission', 'hiring', 'other']),
      }),
    )
    .max(BRIEF_ROUTE_LIMITS.claims),
});
export type CompanyBriefOutput = z.infer<typeof CompanyBriefOutput>;

export const BRIEF_MAX_TOKENS = 1_200;

export const companyBrief = defineLlmRoute({
  name: 'companyBrief',
  prompt: loadPrompt('company-brief'),
  fields: {
    company: {
      schema: z.strictObject({ name: z.string().min(1).max(200) }),
      source: { column: 'companies.name' },
    },
    sources: {
      schema: z
        .array(
          z.strictObject({
            id: z.enum(BRIEF_SOURCE_IDS),
            kind: z.enum(['posting', 'company']),
            title: z.string().max(200).nullable(),
            text: z.string().min(1).max(BRIEF_ROUTE_LIMITS.postingChars),
          }),
        )
        .min(1)
        .max(BRIEF_SOURCE_IDS.length),
      source: {
        derived: 'jobs.description_text of this and recent company postings, and the companies row',
        cls: 'S0',
        untrusted: true,
      },
    },
  },
  output: CompanyBriefOutput,
  maxTokens: BRIEF_MAX_TOKENS,
  cache: 'shared',
  injectionSet: 'company-brief.json',
});
