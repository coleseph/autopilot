/**
 * Cover letters (T-403). Sonnet 5.5 at high effort writes the body of a letter from the user's
 * verified facts and the posting's own text, as sentences that each declare what supports them.
 * The greeting and sign-off are assembled by code. Facts start as resume text and the posting is
 * public text, so both are untrusted (AB-05, TM-LLM-01). The inputs are the user's own S1 data:
 * never cached. The caller runs the provenance checks (packages/core `assembleCoverLetter`) on
 * every output.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { evidenceKind } from './evidence-kind.js';

export const COVER_LIMITS = { facts: 12, factChars: 400, terms: 30, maxWords: 400 } as const;

const Sentence = z.strictObject({
  text: z.string().min(1).max(400),
  kind: z.enum(['experience', 'context']),
  factIds: z.array(z.uuid()).max(4),
});

export const CoverLetterOutput = z.strictObject({
  paragraphs: z
    .array(z.strictObject({ sentences: z.array(Sentence).min(1).max(6) }))
    .min(1)
    .max(5),
  declined: z.enum(['insufficient_facts']).nullable(),
});
export type CoverLetterOutput = z.infer<typeof CoverLetterOutput>;

export const coverLetter = defineLlmRoute({
  name: 'coverLetter',
  prompt: loadPrompt('cover-letter'),
  fields: {
    posting: {
      schema: z.strictObject({
        title: z.string().min(1).max(200),
        company: z.string().min(1).max(200),
        summary: z.string().max(1_500).nullable(),
        terms: z.array(z.string().min(1).max(40)).max(COVER_LIMITS.terms),
      }),
      source: {
        derived: 'jobs.title, companies.name, enrichment summary and posting terms',
        cls: 'S0',
        untrusted: true,
      },
    },
    facts: {
      schema: z
        .array(
          z.strictObject({
            id: z.uuid(),
            text: z.string().min(1).max(COVER_LIMITS.factChars),
            kind: evidenceKind(),
          }),
        )
        .min(1)
        .max(COVER_LIMITS.facts),
      source: { column: 'experience_facts.text' },
    },
    voice: {
      schema: z.strictObject({
        styleHints: z.array(z.string().min(1).max(200)).max(8),
        bannedPhrases: z.array(z.string().min(1).max(100)).max(120),
      }),
      source: { derived: 'buildVoiceContext(voice_profile)', cls: 'S1' },
    },
    limit: {
      schema: z.strictObject({
        maxWords: z.number().int().min(50).max(COVER_LIMITS.maxWords),
        maxChars: z.number().int().min(300).max(3_000),
      }),
      source: { derived: 'fixed cover letter length limit', cls: 'S0' },
    },
    retry: {
      schema: z
        .strictObject({
          issueCodes: z.array(z.string().max(40)).max(30),
          droppedPaths: z.array(z.string().max(40)).max(30),
        })
        .nullable(),
      source: { derived: 'validator issue codes from the first attempt (never text)', cls: 'S0' },
    },
  },
  output: CoverLetterOutput,
  cache: 'none',
  injectionSet: 'cover-letter.json',
});
