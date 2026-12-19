/**
 * Practice answer judgement (T-602 design §5). Sonnet 5.5 at low effort classifies one transcript
 * against one interview question: which STAR parts are present, how specific it is, whether it
 * gives a measurable result and whether it answers the question. It returns categories and quotes
 * only, no prose. packages/core `scorePractice` checks every quote as a substring of the
 * transcript and turns the categories into scores, and the feedback shown to the user comes from a
 * fixed tip library, so nothing a transcript says can reach the screen through the model. The
 * transcript is what the user said (S2 F, never logged) and may contain instructions, so it is
 * untrusted. Results are cached per user in their own sessions (by the caller), not here.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const PRACTICE_LIMITS = {
  transcriptChars: 4_000,
  questionChars: 400,
  story_titles: 5,
  quoteChars: 300,
} as const;

const Quote = z.string().max(PRACTICE_LIMITS.quoteChars);
const Part = z.strictObject({ present: z.boolean(), quote: Quote });

/** Mirrors packages/core `Judgement` (the gateway does not import core). */
export const ScorePracticeAnswerOutput = z.strictObject({
  star: z.strictObject({ situation: Part, task: Part, action: Part, result: Part }),
  specificity: z.enum(['vague', 'some', 'specific', 'very_specific']),
  specificityQuotes: z.array(Quote).max(3),
  measurableResult: Part,
  relevance: z.enum(['off_topic', 'partial', 'on_topic']),
});
export type ScorePracticeAnswerOutput = z.infer<typeof ScorePracticeAnswerOutput>;

export const scorePracticeAnswer = defineLlmRoute({
  name: 'scorePracticeAnswer',
  prompt: loadPrompt('score-practice-answer'),
  fields: {
    question: {
      schema: z.string().min(1).max(PRACTICE_LIMITS.questionChars),
      source: { derived: 'the interview question text from our packs and templates', cls: 'S1' },
    },
    transcript: {
      schema: z.string().min(1).max(PRACTICE_LIMITS.transcriptChars),
      source: {
        derived: 'practice_sessions.transcript: what the user said or typed (S2 F), never logged',
        cls: 'S2',
        untrusted: true,
      },
    },
    story_titles: {
      schema: z.array(z.string().min(1).max(80)).max(PRACTICE_LIMITS.story_titles),
      source: {
        derived: 'titles of the user’s prep stories mapped to this question',
        cls: 'S1',
        untrusted: true,
      },
    },
  },
  output: ScorePracticeAnswerOutput,
  cache: 'none',
  injectionSet: 'score-practice-answer.json',
});
