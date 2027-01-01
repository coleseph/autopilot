/**
 * What the background accepts about filling a step (T-754 part 4): the side panel's requests and
 * the step and watch scripts' replies. Scripts run beside a hostile page, so every reply is parsed
 * strictly and capped. Page text comes back in one place only, the labels of the fields that are
 * the person's, and it goes to the panel as text and nowhere else: never to the API or storage.
 */
import { StepAnswerKey, StepQuestionKey } from '@autopilot/contracts';
import { z } from 'zod';

const tabId = z
  .number()
  .int()
  .nonnegative()
  .max(2 ** 31);
const count = z.number().int().nonnegative().max(1000);

export const StepPanelMessage = z.discriminatedUnion('type', [
  /** What the panel shows for this tab: nothing is opened or injected by asking. */
  z.strictObject({ type: z.literal('step.state'), tabId }),
  /** The person answered the browser's own permission question, asked by the panel itself. */
  z.strictObject({ type: z.literal('step.permission'), tabId, granted: z.boolean() }),
  /** "Fill this step". */
  z.strictObject({ type: z.literal('step.press'), tabId }),
  /** The person read the notice that the site may save what is typed before Submit. */
  z.strictObject({ type: z.literal('step.notice'), tabId }),
  /** "Stop": no more fills or watching in this tab. */
  z.strictObject({ type: z.literal('step.stop'), tabId }),
  /** "Yes, I sent it", when the site's last page was not seen. */
  z.strictObject({ type: z.literal('step.reportSent'), tabId }),
]);
export type StepPanelMessage = z.infer<typeof StepPanelMessage>;

/** The only message a step script sends by itself: the person pressed something in the page. */
export const StepScriptMessage = z.strictObject({ type: z.literal('step.pressed') });

const WHY = z.enum(['unknown', 'never', 'sensitive', 'moves_on', 'ambiguous', 'file_here']);

export const PlanReplySchema = z.union([
  z.strictObject({
    ok: z.literal(false),
    reason: z.enum(['wrong_place', 'account', 'check', 'confirmation', 'unknown']),
  }),
  z.strictObject({
    ok: z.literal(true),
    answerKeys: z.array(StepAnswerKey).max(300),
    questionKeys: z.array(StepQuestionKey).max(300),
    yours: z
      .array(z.strictObject({ label: z.string().max(200), required: z.boolean(), why: WHY }))
      .max(50),
  }),
]);
export type PlanReplyParsed = z.infer<typeof PlanReplySchema>;

export const FillReplySchema = z.union([
  z.strictObject({ status: z.literal('no_plan') }),
  z.strictObject({
    status: z.enum([
      'filled',
      'page_moved',
      'check',
      'wrong_place',
      'account',
      'confirmation',
      'unknown',
    ]),
    counts: z.strictObject({ filled: count, hadSomething: count, yours: count, never: count }),
    filledKeys: z.array(z.string().max(300)).max(300),
  }),
]);
export type FillReplyParsed = z.infer<typeof FillReplySchema>;

export const WatchReplySchema = z.strictObject({
  kind: z.enum(['form_step', 'account', 'confirmation', 'check', 'unknown', 'wrong_place']),
});
export type WatchKind = z.infer<typeof WatchReplySchema>['kind'];
