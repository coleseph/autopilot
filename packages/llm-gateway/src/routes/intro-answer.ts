/**
 * "Tell me about yourself" and its relatives (T-846 part 2). Sonnet 5.5 at high effort writes the
 * answer as short pieces. A piece either cites the verified facts it relies on, or it is the
 * person's own words copied from what they typed (`own`). packages/core `checkIntro` runs the T-401
 * claim checks on every piece, refuses an own piece that is not what the person typed, refuses any
 * reason for a gap, a departure or a change that the person did not give, and measures the spoken
 * length. Facts start as resume text and the person's words are free text, so both are untrusted
 * (AB-05). The inputs are the person's own S1/S2 data: never cached. The person's words reach this
 * route only after the S3 screen has passed them (security ruling 2026-12-31).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { evidenceKind } from './evidence-kind.js';

export const INTRO_ROUTE_LIMITS = {
  roles: 6,
  factsPerRole: 6,
  factChars: 400,
  ownWords: 4,
  ownWordsChars: 600,
  postingTerms: 30,
  pieces: 12,
  pieceChars: 400,
} as const;

/** Mirrors packages/core INTRO_KINDS (the gateway does not import core). */
export const INTRO_KINDS = [
  'intro_30',
  'intro_90',
  'fair_table',
  'why_company',
  'why_leaving',
  'gap',
  'career_change',
] as const;

export const IntroAnswerOutput = z.strictObject({
  pieces: z
    .array(
      z.strictObject({
        text: z.string().min(3).max(INTRO_ROUTE_LIMITS.pieceChars),
        /** Facts the piece relies on; empty only for the person's own words. */
        factIds: z.array(z.uuid()).max(3),
        own: z.boolean(),
      }),
    )
    .max(INTRO_ROUTE_LIMITS.pieces),
  declined: z.enum(['insufficient_facts', 'needs_own_words']).nullable(),
});

export const INTRO_MAX_TOKENS = 3_000;

export const introAnswer = defineLlmRoute({
  name: 'introAnswer',
  prompt: loadPrompt('intro-answer'),
  fields: {
    kind: {
      schema: z.enum(INTRO_KINDS),
      source: { derived: 'the answer kind the person chose', cls: 'S0' },
    },
    targetWords: {
      schema: z.number().int().min(10).max(400),
      source: { derived: 'target seconds for the kind at 150 words a minute', cls: 'S0' },
    },
    roles: {
      schema: z
        .array(
          z.strictObject({
            itemId: z.uuid(),
            title: z.string().min(1).max(200),
            employer: z.string().max(200).nullable(),
            current: z.boolean(),
            kind: evidenceKind(),
            facts: z
              .array(
                z.strictObject({
                  id: z.uuid(),
                  text: z.string().min(1).max(INTRO_ROUTE_LIMITS.factChars),
                }),
              )
              .min(1)
              .max(INTRO_ROUTE_LIMITS.factsPerRole),
          }),
        )
        .max(INTRO_ROUTE_LIMITS.roles),
      source: {
        derived:
          'experience_items title, employer and kind with the text of their citable experience_facts, newest first',
        cls: 'S1',
        untrusted: true,
      },
    },
    posting: {
      schema: z
        .strictObject({
          title: z.string().min(1).max(200),
          company: z.string().max(200).nullable(),
        })
        .nullable(),
      source: {
        derived: 'the job title and company of the application or event the answer is for',
        cls: 'S0',
        untrusted: true,
      },
    },
    terms: {
      schema: z.array(z.string().min(1).max(60)).max(INTRO_ROUTE_LIMITS.postingTerms),
      source: { derived: 'terms from the posting requirements', cls: 'S0', untrusted: true },
    },
    words: {
      schema: z
        .array(z.string().min(1).max(INTRO_ROUTE_LIMITS.ownWordsChars))
        .max(INTRO_ROUTE_LIMITS.ownWords),
      source: {
        derived:
          'what the person typed for this answer (a reason, a gap, why this company), after the S3 screen',
        cls: 'S2',
        untrusted: true,
      },
    },
    voice: {
      schema: z.strictObject({
        styleHints: z.array(z.string().min(1).max(200)).max(8),
        bannedPhrases: z.array(z.string().min(1).max(100)).max(120),
      }),
      source: { derived: 'buildVoiceContext(voice_profile)', cls: 'S1' },
    },
    retry: {
      schema: z
        .strictObject({
          issueCodes: z.array(z.string().max(40)).max(30),
          droppedPaths: z.array(z.string().max(60)).max(40),
          direction: z.enum(['shorter', 'longer']).nullable(),
        })
        .nullable(),
      source: { derived: 'validator issue codes and length direction (never text)', cls: 'S0' },
    },
  },
  output: IntroAnswerOutput,
  maxTokens: INTRO_MAX_TOKENS,
  cache: 'none',
  injectionSet: 'intro-answer.json',
});
