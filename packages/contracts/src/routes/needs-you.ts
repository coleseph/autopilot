import { z } from 'zod';
import { Id, Page, PageQuery, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Needs-you queue (T-410): what the system could not do on its own, with the reason and context,
 * a suggested answer with the facts it came from, and the user's resolution. Answering the last
 * open item of a paused application resumes it.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const Code = z.string().regex(/^[a-z][a-z0-9_]{0,40}$/);
const IntentKey = z.string().regex(/^[a-z][a-z0-9_.]{0,79}$/);

export const NeedsYouItem = z.object({
  id: Id,
  applicationId: Id,
  kind: z.enum(['field', 'application']),
  /** Closed reason code (T-404 decision reasons and application transition reasons). */
  reason: Code,
  questionText: z.string().nullable(),
  options: z.array(z.string()),
  intentKey: z.string().nullable(),
  suggestion: z
    .object({
      text: z.string(),
      /** Provenance: the user's own facts the suggestion was written from. */
      facts: z.array(z.object({ id: Id, text: z.string() })),
    })
    .nullable(),
  job: z.object({ title: z.string(), company: z.string().nullable() }).nullable(),
  /** The answer can also be saved to the answer bank for future applications. */
  canSave: z.boolean(),
  /**
   * T-956: a plain text question. A saved long answer is used only at this employer unless the
   * person also chooses "use for every employer" (`reuseEverywhere` on resolve).
   */
  reuseChoice: z.boolean().optional(),
  /**
   * T-956 ask once: what this plain question may be asking, when its wording looks like a question
   * we never answer from a guess. The person may say which one it is (`confirm_mapping`); the
   * answer then comes only from their saved answer to that question. Absent or empty: no choice.
   */
  mappingChoices: z.array(z.object({ intentKey: IntentKey, label: z.string() })).optional(),
  /** A voluntary self-ID (S3) question: set it on the self-ID screen, then mark the item done. */
  sensitive: z.boolean(),
  createdAt: z.iso.datetime(),
});
export type NeedsYouItem = z.infer<typeof NeedsYouItem>;

export const NeedsYouAction = z.enum(['answer', 'done', 'withdraw', 'confirm_mapping']);
export type NeedsYouAction = z.infer<typeof NeedsYouAction>;

export const NeedsYouOutcome = z.enum(['waiting', 'resuming', 'resumed', 'withdrawn', 'none']);
export type NeedsYouOutcome = z.infer<typeof NeedsYouOutcome>;

export const needsYouList = defineContract({
  id: 'needsYou.list',
  method: 'GET',
  path: '/v1/needs-you',
  query: PageQuery,
  response: Page(NeedsYouItem),
  auth: withMobile(AUTH_WEB),
});

export const needsYouResolve = defineContract({
  id: 'needsYou.resolve',
  method: 'POST',
  path: '/v1/needs-you/:itemId/resolve',
  params: strict({ itemId: Id }),
  body: strict({
    action: NeedsYouAction,
    /** Required for `answer`; the user's own words for the field. */
    text: z.string().trim().min(1).max(4000).optional(),
    /** `answer` only: also save to the answer bank (else use once, for this application only). */
    save: z.boolean().optional(),
    /**
     * T-956: with `save`, a long answer to a plain question is used at every employer, not only
     * this one. Short and closed answers already are.
     */
    reuseEverywhere: z.boolean().optional(),
    /** T-956 `confirm_mapping` only: one of the item's `mappingChoices`. */
    intentKey: IntentKey.optional(),
  }).superRefine((b, ctx) => {
    if ((b.action === 'confirm_mapping') !== (b.intentKey !== undefined))
      ctx.addIssue({ code: 'custom', path: ['intentKey'], message: 'Only with confirm_mapping' });
    if (b.action === 'answer' && b.text === undefined)
      ctx.addIssue({ code: 'custom', path: ['text'], message: 'An answer needs text' });
    if (b.action !== 'answer' && (b.text !== undefined || b.save !== undefined))
      ctx.addIssue({ code: 'custom', path: ['action'], message: 'Only an answer takes text' });
    if (b.reuseEverywhere !== undefined && b.save !== true)
      ctx.addIssue({ code: 'custom', path: ['reuseEverywhere'], message: 'Only a saved answer' });
  }),
  response: z.object({
    itemId: Id,
    applicationId: Id,
    resolution: z.enum(['answered_saved', 'answered_once', 'done', 'withdrawn']),
    outcome: NeedsYouOutcome,
  }),
  auth: withMobile({
    kind: 'owner',
    audiences: ['web'],
    resource: 'needs_you_item',
    idParam: 'itemId',
  }),
});
