import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract } from '../route';
import {
  FACT_KEYS,
  FactKey,
  QUESTION_FACTS,
  StartFacts,
  StartPay,
  StartState,
  Widening,
  WideningKind,
  COUNT_STOP,
} from '../start';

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

/**
 * What the page shows as the count of jobs that fit, sent back so that "up from 533" can be said (T-865 D8).
 * It is used for one sentence only, so a made-up number fools nobody else.
 */
export const StartShown = strict({ fits: z.number().int().min(0).max(COUNT_STOP) });
export type StartShown = z.infer<typeof StartShown>;

/** The answer to "base pay, or base pay and commission?" for a figure held back (T-867). */
export const StartPayBasis = strict({ pay: StartPay, basis: z.enum(['base', 'total']) });
export type StartPayBasis = z.infer<typeof StartPayBasis>;

export const StartFactsInput = strict({
  shown: StartShown.optional(),
  payBasis: StartPayBasis.optional(),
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

/** The start page's own limit on a typed message (T-866 D1). */
export const MAX_START_MESSAGE_CHARS = 2_000;

/** "Is it one of these?": a choice that the page shows and the visitor taps (T-866 D6). Nothing about it is stored. */
export const StartChoice = z.object({
  fact: z.enum(['titles', 'where']),
  /** The catalogue's own spelling of what was meant, for the question. */
  name: z.string().max(120),
  options: z
    .array(z.object({ id: Id, name: z.string().max(120) }))
    .min(1)
    .max(3),
});
export type StartChoice = z.infer<typeof StartChoice>;

/** One line of "What I know so far": a fact in plain words, which the page can change or remove. */
export const StartPanelLine = z.object({
  fact: FactKey,
  label: z.string().max(40),
  text: z.string().max(300),
});
export type StartPanelLine = z.infer<typeof StartPanelLine>;

/** One sentence of the reply, with the id of its template (T-864 `reply`). The page renders it as text. */
export const StartLine = z.object({ id: z.string().max(40), text: z.string().max(400) });
export type StartLine = z.infer<typeof StartLine>;

/** The value a tapped answer sets: the same shapes as `StartFactValues`, which the API checks again. */
const answerValue = z.union([z.boolean(), z.string(), z.array(z.string()).max(3)]);

/** A question the picker put, with its tappable answers. Pay has none: it is typed. */
export const StartQuestion = z.object({
  fact: z.enum(QUESTION_FACTS),
  line: StartLine,
  answers: z.array(z.object({ label: z.string().max(60), value: answerValue })).max(6),
});
export type StartQuestion = z.infer<typeof StartQuestion>;

/** What the picker chose next (T-864 `pickNext`), worked out on the server from the same counts. */
export const StartNext = z.discriminatedUnion('is', [
  z.object({ is: z.literal('ask'), questions: z.array(StartQuestion).min(1).max(2) }),
  z.object({
    is: z.literal('widen'),
    offer: Widening,
    line: StartLine,
    /** The facts that taking the offer sets, for the page to send back as `set`. */
    set: StartFactValues,
  }),
]);
export type StartNext = z.infer<typeof StartNext>;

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
  /** At most one, titles first. Null when nothing is unclear. */
  choice: StartChoice.nullable(),
  /** What the page says, in order. Every word is from a template; model text is never in it. */
  lines: z.array(StartLine).max(8),
  /** A question or a widening to offer; null when nothing is left to ask. */
  next: StartNext.nullable(),
  /** "What I know so far", in the order of the facts. */
  panel: z.array(StartPanelLine).max(8),
  /**
   * A pay figure from someone with a sales title, held back and not saved: the page asks base pay or
   * base pay and commission, and sends `payBasis` with the answer (T-867 AC 6).
   */
  payCheck: StartPay.nullable(),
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

/** What the visitor typed (T-866 D1). The text goes through the S3 screen first and is never stored. */
export const StartMessageInput = strict({
  shown: StartShown.optional(),
  noticeVersion: z.number().int().positive(),
  text: z.string().min(1).max(MAX_START_MESSAGE_CHARS),
});
export type StartMessageInput = z.infer<typeof StartMessageInput>;

/** Reads one typed message into facts; sends a new cookie. 503 while the word lists are not loaded. */
export const startMessages = defineContract({
  id: 'start.messages',
  method: 'POST',
  path: '/v1/start/messages',
  body: StartMessageInput,
  response: StartAnswer,
  auth: { kind: 'guest' },
  rateLimit: 'start_message',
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
