/**
 * STAR stories for interview prep (T-601 design §5.2). Sonnet 5.5 at high effort writes stories
 * from the user's verified facts, grouped by experience item. Every sentence declares the facts it
 * relies on; packages/core `checkStories` runs the T-401 provenance checks on every output and
 * drops whatever the cited facts do not support. Facts start as resume text, so they are
 * untrusted (AB-05). The inputs are the user's own S1 data: never cached.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { evidenceKind } from './evidence-kind.js';

export const STAR_LIMITS = {
  items: 10,
  factsPerItem: 6,
  factChars: 400,
  competencies: 13,
  stories: 12,
} as const;

/** Mirrors packages/core COMPETENCIES (the gateway does not import core). */
export const STAR_COMPETENCIES = [
  'ownership',
  'collaboration',
  'conflict',
  'ambiguity',
  'prioritization',
  'failure',
  'leadership',
  'influence',
  'communication',
  'customer_focus',
  'technical_depth',
  'learning',
  'motivation',
] as const;

const Sentence = z.strictObject({
  text: z.string().min(3).max(300),
  factIds: z.array(z.uuid()).min(1).max(3),
});

export const DraftStarStoriesOutput = z.strictObject({
  stories: z
    .array(
      z.strictObject({
        itemId: z.uuid(),
        title: z.string().min(3).max(80),
        competencies: z.array(z.enum(STAR_COMPETENCIES)).min(1).max(3),
        situation: z.array(Sentence).max(2),
        task: z.array(Sentence).max(2),
        action: z.array(Sentence).min(1).max(4),
        result: z.array(Sentence).max(2),
      }),
    )
    .max(STAR_LIMITS.stories),
  declined: z.enum(['insufficient_facts']).nullable(),
});
export type DraftStarStoriesOutput = z.infer<typeof DraftStarStoriesOutput>;

export const STAR_MAX_TOKENS = 6_000;

export const draftStarStories = defineLlmRoute({
  name: 'draftStarStories',
  prompt: loadPrompt('draft-star-stories'),
  fields: {
    items: {
      schema: z
        .array(
          z.strictObject({
            itemId: z.uuid(),
            role: z.strictObject({
              title: z.string().min(1).max(200),
              employer: z.string().max(200).nullable(),
              kind: evidenceKind(),
            }),
            facts: z
              .array(
                z.strictObject({
                  id: z.uuid(),
                  text: z.string().min(1).max(STAR_LIMITS.factChars),
                }),
              )
              .min(1)
              .max(STAR_LIMITS.factsPerItem),
          }),
        )
        .min(1)
        .max(STAR_LIMITS.items),
      source: {
        derived:
          'experience_items title and employer with the text of their citable experience_facts',
        cls: 'S1',
        untrusted: true,
      },
    },
    competencies: {
      schema: z.array(z.enum(STAR_COMPETENCIES)).max(STAR_LIMITS.competencies),
      source: { derived: 'posting competencies from the fixed keyword map', cls: 'S0' },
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
        })
        .nullable(),
      source: { derived: 'validator issue codes from the first attempt (never text)', cls: 'S0' },
    },
  },
  output: DraftStarStoriesOutput,
  maxTokens: STAR_MAX_TOKENS,
  cache: 'none',
  injectionSet: 'draft-star-stories.json',
});
