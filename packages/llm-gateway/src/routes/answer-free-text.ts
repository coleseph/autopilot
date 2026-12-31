/**
 * Free-text application answers (T-404, docs/design/T-404.md section 6). Sonnet 5.5 at medium
 * effort composes an answer from the user's verified facts, as sentences that each declare what
 * supports them. The response is never cached: the inputs are the user's own S1 content. The
 * caller runs `checkComposedAnswer` (packages/core) on every output; nothing here is trusted.
 * Only standard-risk, S1 intents with a text policy are ever sent (the worker enforces this).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { evidenceKind } from './evidence-kind.js';

export const COMPOSABLE_INTENTS = ['why_this_role', 'describe_project'] as const;

export const AnswerFreeTextOutput = z.strictObject({
  sentences: z
    .array(
      z.strictObject({
        text: z.string().min(1).max(400),
        kind: z.enum(['experience', 'context']),
        factIds: z.array(z.uuid()).max(6),
      }),
    )
    .min(1)
    .max(12),
  declined: z.enum(['insufficient_facts', 'question_unclear']).nullable(),
});
export type AnswerFreeTextOutput = z.infer<typeof AnswerFreeTextOutput>;

export const answerFreeText = defineLlmRoute({
  name: 'answerFreeText',
  prompt: loadPrompt('answer-free-text'),
  fields: {
    question: {
      schema: z.string().min(1).max(1_000),
      source: { derived: 'form question label and description', cls: 'S1', untrusted: true },
    },
    intent: {
      schema: z.enum(COMPOSABLE_INTENTS),
      source: { derived: 'matched intent key', cls: 'S0' },
    },
    facts: {
      schema: z
        .array(
          z.strictObject({
            id: z.uuid(),
            text: z.string().min(1).max(2_000),
            kind: evidenceKind(),
          }),
        )
        .min(1)
        .max(12),
      source: { column: 'experience_facts.text' },
    },
    posting: {
      schema: z
        .strictObject({
          company: z.string().max(200),
          title: z.string().max(300),
          summary: z.string().max(1_500),
          terms: z.array(z.string().max(100)).max(30),
        })
        .nullable(),
      source: { derived: 'job enrichment summary and terms', cls: 'S0', untrusted: true },
    },
    voice: {
      schema: z.strictObject({
        styleHints: z.array(z.string().max(200)).max(8),
        bannedPhrases: z.array(z.string().min(1).max(100)).max(100),
      }),
      source: { derived: 'voice context (T-209)', cls: 'S1' },
    },
    limit: {
      schema: z.strictObject({
        maxChars: z.number().int().min(50).max(5_000),
        targetChars: z.number().int().min(40).max(5_000),
        maxWords: z.number().int().min(10).max(1_000).optional(),
      }),
      source: { derived: 'length limit parsed from the field', cls: 'S0' },
    },
    retry: {
      schema: z
        .strictObject({
          issueCodes: z.array(z.string().max(40)).max(30),
          droppedPaths: z.array(z.string().max(40)).max(12),
        })
        .nullable(),
      source: { derived: 'validator issue codes from the first attempt (never text)', cls: 'S0' },
    },
  },
  output: AnswerFreeTextOutput,
  cache: 'none',
  injectionSet: 'answer-free-text.json',
});
