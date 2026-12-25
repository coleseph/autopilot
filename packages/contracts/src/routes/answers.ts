import { z } from 'zod';
import { Page, PageQuery, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Standard answers and the voluntary self-ID screen (T-206). Self-ID answers are S3: they are stored
 * encrypted, never appear in a list, and are returned only by `selfId.get`, which needs step-up and is
 * audited. The screen's status carries questions and options but never a stored choice, so nothing
 * can be pre-selected.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

const IntentKey = z
  .string()
  .min(1)
  .max(80)
  .regex(/^[a-z0-9_]+$/);
const KeyParams = strict({ intentKey: IntentKey });

export const AnswerItem = z.object({
  intentKey: IntentKey,
  label: z.string(),
  answerType: z.string(),
  value: z.string(),
  source: z.enum(['user', 'pack', 'composed']),
  confirmedAt: z.iso.datetime().nullable(),
});
export type AnswerItem = z.infer<typeof AnswerItem>;

export const answersList = defineContract({
  id: 'answers.list',
  method: 'GET',
  path: '/v1/answers',
  query: PageQuery,
  response: Page(AnswerItem),
  auth: withMobile(AUTH_WEB),
});

export const answersPut = defineContract({
  id: 'answers.put',
  method: 'PUT',
  path: '/v1/answers/:intentKey',
  params: KeyParams,
  body: strict({ value: z.string().trim().min(1).max(2000) }),
  response: AnswerItem,
  auth: withMobile(AUTH_WEB),
});

export const SelfIdQuestionOut = z.object({
  intentKey: IntentKey,
  label: z.string(),
  explanation: z.string(),
  multi: z.boolean(),
  required: z.boolean(),
  options: z.array(z.object({ id: z.string(), label: z.string() })),
  answered: z.boolean(),
});

export const selfIdStatus = defineContract({
  id: 'selfId.status',
  method: 'GET',
  path: '/v1/self-id',
  response: z.object({ questions: z.array(SelfIdQuestionOut), complete: z.boolean() }),
  auth: withMobile(AUTH_WEB),
});

export const selfIdGet = defineContract({
  id: 'selfId.get',
  method: 'GET',
  path: '/v1/self-id/:intentKey',
  params: KeyParams,
  response: z.object({ intentKey: IntentKey, choices: z.array(z.string()) }),
  auth: withMobile(AUTH_WEB),
  stepUp: true,
  externalIo: true,
});

export const selfIdPut = defineContract({
  id: 'selfId.put',
  method: 'PUT',
  path: '/v1/self-id/:intentKey',
  params: KeyParams,
  body: strict({ choices: z.array(z.string().min(1).max(60)).min(1).max(8) }),
  response: z.object({ intentKey: IntentKey, answered: z.literal(true) }),
  auth: withMobile(AUTH_WEB),
  externalIo: true,
});
