/**
 * `chooseSendRoute` (T-957 D12, with the T-969 in-app rule and the T-759 order): the one pure
 * function that says how an application placed as `send` goes out. Rules, in order (ADR-0042):
 *
 *   1. A job an employer wrote in the app (`formHost` `autopilot`) always goes `in_app`. It needs
 *      neither a browser nor the runner, and no other route may ever take it (T-969 D3).
 *   2. The cloud runner, whenever its own gate is open for this person and this hiring system
 *      (the T-959 switch, read fresh by the caller). A paired extension does not come before it.
 *   3. The extension, when the runner may not send and the person has a paired installation seen
 *      in the last 10 minutes that is not paused. Pass `extension: null` while the extension
 *      cannot send at all (until T-957 is on main): nobody is ever asked to install it to send.
 *   4. Otherwise wait, with the reason.
 *
 * This function opens nothing: a closed gate stays closed whatever else is passed. Input that
 * does not validate waits (fail closed): a wait sends nothing.
 */
import { z } from 'zod';

/** Who hosts the form. Kept equal to ats-core `FORM_HOSTS` by a test there. */
export const SEND_FORM_HOSTS = ['greenhouse', 'lever', 'ashby', 'autopilot'] as const;

export const EXTENSION_FRESH_MS = 10 * 60 * 1000;

export const SendRouteInput = z.strictObject({
  formHost: z.enum(SEND_FORM_HOSTS),
  extension: z
    .strictObject({
      lastSeenAt: z.date(),
      paused: z.boolean(),
    })
    .nullable(),
  /** The runner's own gate (T-959 switch for the runner route, read fresh). */
  runnerOpen: z.boolean(),
  now: z.date(),
});
export type SendRouteInput = z.infer<typeof SendRouteInput>;

export type SendRouteChoice = 'in_app' | 'extension' | 'runner' | 'wait';

/**
 * Why an application waits. Each says what is closed, never anything about the person:
 * `runner_closed` covers a switch that is closed and one that could not be read.
 */
export const SEND_WAIT_REASONS = [
  'runner_closed',
  'extension_paused',
  'extension_away',
  'invalid_input',
] as const;
export type SendWaitReason = (typeof SEND_WAIT_REASONS)[number];

export type SendRouteDecision =
  | { readonly route: Exclude<SendRouteChoice, 'wait'>; readonly reason: null }
  | { readonly route: 'wait'; readonly reason: SendWaitReason };

/** The route and, for a wait, its reason. Every wait here also means the runner's gate is closed. */
export function explainSendRoute(input: unknown): SendRouteDecision {
  const parsed = SendRouteInput.safeParse(input);
  if (!parsed.success) return { route: 'wait', reason: 'invalid_input' };
  const i = parsed.data;
  if (i.formHost === 'autopilot') return { route: 'in_app', reason: null };
  if (i.runnerOpen) return { route: 'runner', reason: null };
  const e = i.extension;
  if (e === null) return { route: 'wait', reason: 'runner_closed' };
  if (e.paused) return { route: 'wait', reason: 'extension_paused' };
  // Milliseconds since the installation was last seen: fresh is the last 10 minutes, not the future.
  const age = i.now.getTime() - e.lastSeenAt.getTime();
  if (age >= 0 && age <= EXTENSION_FRESH_MS) return { route: 'extension', reason: null };
  return { route: 'wait', reason: 'extension_away' };
}

export function chooseSendRoute(input: unknown): SendRouteChoice {
  return explainSendRoute(input).route;
}
