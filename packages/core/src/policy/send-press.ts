/**
 * Whether a person may press Send in our app for one application (T-1011, ADR-0042). Pure: the
 * caller reads every fact fresh, in the transaction of the press. Anything that does not validate,
 * or that is not known, refuses (fail closed): a refusal shows the link and the prepared answers,
 * as before, and sends nothing.
 *
 * A press is offered only when all of these hold, checked in this order:
 *   1. the application waits for the person's review;
 *   2. the form is on Greenhouse, Lever or Ashby (the systems the runner sends on);
 *   3. automatic sending is not stopped (the kill switch);
 *   4. the runner's T-959 switch is open for this person on that system;
 *   5. the terms register allows an automatic send there. `one_click` and `manual` do not: when a
 *      site's terms need the person to send it themselves, they do so in their own browser;
 *   6. the stored form is usable and no question still waits for an answer;
 *   7. every reason the application waits for a click is one a press can meet: a statement to
 *      certify, or the person's own choice to review. A check that needs a person, an account or a
 *      closed rollout are met only in the person's own browser.
 */
import { z } from 'zod';
import type { PlacementReasonCode } from './placement.js';

export const PRESS_SYSTEMS = ['greenhouse', 'lever', 'ashby'] as const;

/** The click reasons (`applications.placement_reasons`) a press in our app can meet. */
export const PRESSABLE_REASONS = [
  'certification_question',
  'review_chosen',
  'not_in_approval',
] as const satisfies readonly PlacementReasonCode[];

export const PRESS_REFUSALS = [
  'invalid',
  'not_in_review',
  'system_not_covered',
  'sending_stopped',
  'route_closed',
  'terms',
  'form_not_ready',
  'answers_open',
  'employer_confirm_needed',
  'needs_own_browser',
] as const;
export type PressRefusal = (typeof PRESS_REFUSALS)[number];

export const PressFacts = z.strictObject({
  state: z.string().max(64),
  ats: z.string().max(64),
  /** True when the kill switch is on, or could not be read. */
  killed: z.boolean(),
  /** The T-959 switch for the runner route and this person, read fresh. */
  runnerOpen: z.boolean(),
  /** The terms register's answer; null when there is no entry or it could not be read. */
  terms: z.enum(['auto_allowed', 'one_click', 'manual']).nullable(),
  /** The job's stored form is the current one and can be read. */
  formUsable: z.boolean(),
  openQuestions: z.number().int().min(0),
  /** The job is at an employer the person excluded (or may be): approving it by hand needs their confirmation (T-998 AC 9). True when it could not be read. */
  employerConfirmNeeded: z.boolean(),
  placementReasons: z.array(z.string().max(64)).max(64),
});
export type PressFacts = z.infer<typeof PressFacts>;

export type PressOffer =
  | { readonly offered: true; readonly refusal: null }
  | { readonly offered: false; readonly refusal: PressRefusal };

const no = (refusal: PressRefusal): PressOffer => ({ offered: false, refusal });

const pressable = PRESSABLE_REASONS as readonly string[];

/** The rules in order: the first that fails names the refusal. */
const RULES: readonly (readonly [PressRefusal, (f: PressFacts) => boolean])[] = [
  ['not_in_review', (f) => f.state === 'awaiting_review'],
  ['system_not_covered', (f) => (PRESS_SYSTEMS as readonly string[]).includes(f.ats)],
  ['sending_stopped', (f) => !f.killed],
  ['route_closed', (f) => f.runnerOpen],
  ['terms', (f) => f.terms === 'auto_allowed'],
  ['form_not_ready', (f) => f.formUsable],
  ['answers_open', (f) => f.openQuestions === 0],
  ['employer_confirm_needed', (f) => !f.employerConfirmNeeded],
  // No stored reason at all means the placement is unknown, which is not a yes.
  [
    'needs_own_browser',
    (f) => f.placementReasons.length > 0 && f.placementReasons.every((r) => pressable.includes(r)),
  ],
];

export function pressOffer(input: unknown): PressOffer {
  const parsed = PressFacts.safeParse(input);
  if (!parsed.success) return no('invalid');
  const failed = RULES.find(([, holds]) => !holds(parsed.data));
  return failed === undefined ? { offered: true, refusal: null } : no(failed[0]);
}
