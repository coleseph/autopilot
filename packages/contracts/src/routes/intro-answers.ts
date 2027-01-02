import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * Introduction answers (T-846): "tell me about yourself", a fair-table answer, why this company, why
 * leaving, a gap and a career change. The person asks for a draft (the words they type go to a
 * short-lived request row, never into the route's response or a log), reads it, edits it, practises
 * it aloud, and keeps versions per profile. A refusal is a fixed code: it never says which of the
 * person's words were held back.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const owner = (idParam: string): AuthPolicy => ({
  kind: 'owner',
  audiences: ['web'],
  resource: 'intro_version',
  idParam,
});

export const INTRO_ANSWER_KINDS = [
  'intro_30',
  'intro_90',
  'fair_table',
  'why_company',
  'why_leaving',
  'gap',
  'career_change',
] as const;
export const IntroAnswerKind = z.enum(INTRO_ANSWER_KINDS);
export type IntroAnswerKind = z.infer<typeof IntroAnswerKind>;

export const INTRO_PROFILE_MAX = 40;
export const INTRO_WORDS_BOXES = 4;
export const INTRO_WORDS_MAX = 600;
export const INTRO_EDIT_MAX = 4_000;

/** Why a request came back empty. Fixed codes, never text. */
export const IntroRefusal = z.enum([
  'not_found',
  'words_not_clean',
  'needs_own_words',
  'no_facts',
  'declined',
  'over_budget',
  'failed',
  'save_full',
  'save_invalid',
  'save_facts_not_yours',
]);

export const IntroVersionView = z.object({
  id: Id,
  kind: IntroAnswerKind,
  profileKey: z.string(),
  /** The answer in speaking order; `own` marks the person's own words. */
  pieces: z.array(z.object({ text: z.string(), own: z.boolean() })),
  text: z.string(),
  /** Spoken length at 150 words a minute. */
  seconds: z.int(),
  /** True when the person edited it: their own text, with no fact behind it. */
  edited: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type IntroVersionView = z.infer<typeof IntroVersionView>;

export const IntroRequestView = z.object({
  id: Id,
  kind: IntroAnswerKind,
  profileKey: z.string(),
  status: z.enum(['queued', 'ready', 'off_length', 'refused', 'failed']),
  refusal: IntroRefusal.nullable(),
  versionId: Id.nullable(),
  createdAt: z.iso.datetime(),
});
export type IntroRequestView = z.infer<typeof IntroRequestView>;

export const IntroAnswersView = z.object({
  versions: z.array(IntroVersionView),
  requests: z.array(IntroRequestView),
});
export type IntroAnswersView = z.infer<typeof IntroAnswersView>;

export const introAnswersList = defineContract({
  id: 'introAnswers.list',
  method: 'GET',
  path: '/v1/intro-answers',
  response: IntroAnswersView,
  auth: AUTH_WEB,
});

export const introAnswersRequest = defineContract({
  id: 'introAnswers.request',
  method: 'POST',
  path: '/v1/intro-answers/requests',
  body: strict({
    kind: IntroAnswerKind,
    profileKey: z.string().trim().min(1).max(INTRO_PROFILE_MAX),
    /** The job the answer is for; leave out for a fair table or a general introduction. */
    jobId: Id.optional(),
    ownWords: z.array(z.string().max(INTRO_WORDS_MAX)).max(INTRO_WORDS_BOXES),
  }),
  response: IntroRequestView,
  auth: AUTH_WEB,
});

export const introAnswersEdit = defineContract({
  id: 'introAnswers.edit',
  method: 'POST',
  path: '/v1/intro-answers/:versionId/edit',
  params: strict({ versionId: Id }),
  body: strict({ text: z.string().trim().min(1).max(INTRO_EDIT_MAX) }),
  response: IntroVersionView,
  auth: owner('versionId'),
});

export const introAnswersDelete = defineContract({
  id: 'introAnswers.delete',
  method: 'DELETE',
  path: '/v1/intro-answers/:versionId',
  params: strict({ versionId: Id }),
  response: z.object({ ok: z.literal(true) }),
  auth: owner('versionId'),
});

/** Removes a finished request (an answer that did not come out) from the person's list. */
export const introAnswersDismiss = defineContract({
  id: 'introAnswers.dismiss',
  method: 'DELETE',
  path: '/v1/intro-answers/requests/:requestId',
  params: strict({ requestId: Id }),
  response: z.object({ ok: z.literal(true) }),
  auth: AUTH_WEB,
});

/** The five routes, for the route table. */
export const introAnswerRoutes = {
  'introAnswers.list': introAnswersList,
  'introAnswers.request': introAnswersRequest,
  'introAnswers.edit': introAnswersEdit,
  'introAnswers.delete': introAnswersDelete,
  'introAnswers.dismiss': introAnswersDismiss,
} as const;
