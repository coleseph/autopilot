import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Interview practice (T-602, docs/design/T-602.md section 8). A session is one question answered
 * once, aloud or by typing. Scores come from the rubric in packages/core; the feedback is a fixed
 * tip library plus quotes the transcript really contains.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const owner = (idParam: string): AuthPolicy => ({
  kind: 'owner',
  audiences: ['web'],
  resource: 'practice_session',
  idParam,
});

export const QuestionKey = z.string().regex(/^(pack|req|common):[A-Za-z0-9_-]{1,64}$/);
export const PracticeMode = z.enum(['voice', 'text']);
export const PracticeStatus = z.enum([
  'awaiting_answer',
  'transcribing',
  'scoring',
  'done',
  'failed',
]);
export const PracticeFailure = z.enum([
  'stt_failed',
  'too_short',
  'too_long',
  'no_speech',
  'score_unavailable',
]);
export const PRACTICE_TEXT_MAX = 4000;
export const PRACTICE_TEXT_MIN_WORDS = 15;
/** Longest spoken answer, claimed by the client or measured from the transcript (T-602). */
export const PRACTICE_VOICE_MAX_MS = 180_000;

const Dimensions = z.object({
  star: z.number().nullable(),
  specificity: z.number().nullable(),
  result: z.number().nullable(),
  relevance: z.number().nullable(),
  length: z.number().nullable(),
  pace: z.number().nullable(),
  fillers: z.number().nullable(),
});

export const PracticeSessionView = z.object({
  id: Id,
  mode: PracticeMode,
  status: PracticeStatus,
  failure: PracticeFailure.nullable(),
  questionKey: QuestionKey,
  questionText: z.string(),
  transcript: z.string().nullable(),
  /** Null until scored. */
  score: z
    .object({
      overall: z.number().int().min(0).max(100),
      dimensions: Dimensions,
      modelScored: z.boolean(),
      tips: z.array(z.object({ dimension: z.string(), text: z.string() })),
      /** Quotes the transcript really contains, for "what worked". */
      worked: z.array(z.object({ part: z.string(), quote: z.string() })),
      metrics: z
        .object({ speakingMs: z.number(), words: z.number(), wpm: z.number(), fillers: z.number() })
        .nullable(),
    })
    .nullable(),
  createdAt: z.iso.datetime(),
});
export type PracticeSessionView = z.infer<typeof PracticeSessionView>;

export const practiceCreate = defineContract({
  id: 'practice.create',
  method: 'POST',
  path: '/v1/practice/sessions',
  body: strict({ questionKey: QuestionKey, mode: PracticeMode }),
  response: PracticeSessionView,
  auth: withMobile(AUTH_WEB),
});

export const practiceAnswer = defineContract({
  id: 'practice.answer',
  method: 'POST',
  path: '/v1/practice/sessions/:sessionId/answer',
  params: strict({ sessionId: Id }),
  body: strict({
    text: z.string().max(PRACTICE_TEXT_MAX).optional(),
    fileId: Id.optional(),
    durationMs: z.int().min(1).max(PRACTICE_VOICE_MAX_MS).optional(),
  }).superRefine((b, ctx) => {
    const typed = b.text !== undefined;
    const spoken = b.fileId !== undefined && b.durationMs !== undefined;
    if (typed === spoken || (b.fileId === undefined) !== (b.durationMs === undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['text'],
        message: 'Send either text, or a fileId with its durationMs',
      });
  }),
  response: PracticeSessionView,
  auth: withMobile(owner('sessionId')),
});

export const practiceGet = defineContract({
  id: 'practice.get',
  method: 'GET',
  path: '/v1/practice/sessions/:sessionId',
  params: strict({ sessionId: Id }),
  response: PracticeSessionView,
  auth: withMobile(owner('sessionId')),
});

export const practiceDelete = defineContract({
  id: 'practice.delete',
  method: 'DELETE',
  path: '/v1/practice/sessions/:sessionId',
  params: strict({ sessionId: Id }),
  response: z.object({ ok: z.literal(true) }),
  auth: withMobile(owner('sessionId')),
});

export const practiceQueue = defineContract({
  id: 'practice.queue',
  method: 'GET',
  path: '/v1/practice/queue',
  response: z.object({
    items: z.array(
      z.object({
        questionKey: QuestionKey,
        questionText: z.string(),
        reason: z.enum(['due', 'new_pack', 'common']),
        box: z.number().int().min(1).max(5).nullable(),
      }),
    ),
  }),
  auth: withMobile(AUTH_WEB),
});

/** What the practice screen needs before it offers the microphone (AC 4, AC 5). */
export const VoiceStatus = z.object({
  /** The voice_practice flag, guarded by the opt-out and sweep checks. */
  available: z.boolean(),
  consented: z.boolean(),
  /** Seconds of spoken practice left this month on the user's plan. */
  secondsLeft: z.int().min(0),
  maxAnswerSeconds: z.literal(180),
});
export type VoiceStatus = z.infer<typeof VoiceStatus>;

export const practiceVoiceStatus = defineContract({
  id: 'practice.voiceStatus',
  method: 'GET',
  path: '/v1/practice/voice',
  response: VoiceStatus,
  auth: withMobile(AUTH_WEB),
});

export const practiceVoiceConsent = defineContract({
  id: 'practice.voiceConsent',
  method: 'PUT',
  path: '/v1/practice/voice/consent',
  body: strict({ granted: z.boolean() }),
  response: VoiceStatus,
  auth: withMobile(AUTH_WEB),
});
