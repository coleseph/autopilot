import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract } from '../route';
import { FACT_KEYS, FactKey, StartFacts, StartState, WideningKind, COUNT_STOP } from '../start';

/**
 * The start page's API for visitors without an account (T-863 D9). Every answer has the same shape. A
 * refused count is an answer, not an error: the fact was saved, and the page says the refusal with the
 * templates of T-864 (`limit_counts`, `limit_jobs`), which offer sign-up.
 */
const facts = StartFacts.shape;

/** A fact as the page sends it. The API adds where it came from: a tap is `tapped` and confirmed. */
export const StartFactValues = strict({
  titles: facts.titles.unwrap().shape.value.optional(),
  where: facts.where.unwrap().shape.value.optional(),
  level: facts.level.unwrap().shape.value.optional(),
  lowestPay: facts.lowestPay.unwrap().shape.value.optional(),
  workType: facts.workType.unwrap().shape.value.optional(),
  needsSponsorship: facts.needsSponsorship.unwrap().shape.value.optional(),
  usPerson: facts.usPerson.unwrap().shape.value.optional(),
  clearance: facts.clearance.unwrap().shape.value.optional(),
});
export type StartFactValues = z.infer<typeof StartFactValues>;

export const StartFactsInput = strict({
  /** The version of START_NOTICE that the page showed. Another one is 409 `notice_outdated`. */
  noticeVersion: z.number().int().positive(),
  /** Removals and skips come first, then `set`. All empty: count again and change nothing. */
  remove: z.array(FactKey).max(FACT_KEYS.length).default([]),
  skip: z.array(FactKey).max(FACT_KEYS.length).default([]),
  decline: z.array(WideningKind).max(WideningKind.options.length).default([]),
  set: StartFactValues.default({}),
});
export type StartFactsInput = z.infer<typeof StartFactsInput>;

/** Why a request was a 409, in `error.details[0].code`. */
export const START_CONFLICTS = ['start_busy', 'notice_outdated'] as const;
export type StartConflict = (typeof START_CONFLICTS)[number];

const refused = z.object({ is: z.literal('refused'), by: z.enum(['limit', 'unavailable']) });
/** Nothing was counted: the state was only read, or a title or a place is still missing. */
const notCounted = z.object({ is: z.literal('not_counted') });

/** A sample job: facts only, no description (D-32). T-865 fills it. */
export const StartJob = z.object({
  id: Id,
  title: z.string(),
  company: z.string(),
  place: z.string().nullable(),
  pay: z
    .object({
      min: z.number().nullable(),
      max: z.number().nullable(),
      period: z.enum(['year', 'hour']),
    })
    .nullable(),
  postedAt: z.iso.datetime().nullable(),
});
export type StartJob = z.infer<typeof StartJob>;
export const MAX_SAMPLE_JOBS = 5;

const counted = z.number().int().min(0).max(COUNT_STOP);
export const StartAnswer = z.object({
  state: StartState,
  count: z.discriminatedUnion('is', [
    z.object({ is: z.literal('ok'), fits: counted, depends: counted }),
    refused,
    notCounted,
  ]),
  jobs: z.discriminatedUnion('is', [
    z.object({ is: z.literal('ok'), jobs: z.array(StartJob).max(MAX_SAMPLE_JOBS) }),
    refused,
    notCounted,
  ]),
  /** No model reads this visitor's messages right now: limits, budget, notice or an outage. */
  rulesOnly: z.boolean(),
});
export type StartAnswer = z.infer<typeof StartAnswer>;

/** What the API knows about this visitor. Creates nothing and counts nothing. */
export const startGet = defineContract({
  id: 'start.get',
  method: 'GET',
  path: '/v1/start',
  response: StartAnswer,
  auth: { kind: 'guest' },
  rateLimit: 'start',
});

/** Saves what the visitor tapped, edited or filled in, and counts again. Sends a new cookie each time. */
export const startFacts = defineContract({
  id: 'start.facts',
  method: 'PUT',
  path: '/v1/start/facts',
  body: StartFactsInput,
  response: StartAnswer,
  auth: { kind: 'guest' },
  rateLimit: 'start',
});

/** "Clear everything". */
export const startClear = defineContract({
  id: 'start.clear',
  method: 'DELETE',
  path: '/v1/start',
  response: StartAnswer,
  auth: { kind: 'guest' },
  rateLimit: 'start_clear',
});
