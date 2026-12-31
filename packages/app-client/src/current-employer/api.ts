/**
 * Calls for the person's current employer (T-998). The website and the phone use the same two: read
 * the answers, and save them. The API decides what needs a step-up; allowing an employer the person
 * excluded is the `put`, and a `patch` that would do it comes back as `'needs_step_up'`.
 */
import {
  ApiError,
  callRoute,
  currentEmployerGet,
  currentEmployerPatch,
  currentEmployerPut,
  type CurrentEmployerBody,
  type CurrentEmployerView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { CurrentEmployerBody, CurrentEmployerView };

export function loadCurrentEmployer(call: Call): Promise<Outcome<CurrentEmployerView>> {
  return call((opts) => callRoute(currentEmployerGet, undefined, opts));
}

/**
 * Saves the answers. `stepUp` false is the plain save (first answer, or only tightening); true is the
 * one that may relax an exclusion and carries the step-up grant of `call`. A 409 on the plain save
 * means it would relax one: the value `'needs_step_up'` lets the screen ask for the check.
 */
export function saveCurrentEmployer(
  call: Call,
  body: CurrentEmployerBody,
  stepUp: boolean,
): Promise<Outcome<CurrentEmployerView | 'needs_step_up'>> {
  return call(async (opts) => {
    try {
      return await callRoute(stepUp ? currentEmployerPut : currentEmployerPatch, { body }, opts);
    } catch (err) {
      if (err instanceof ApiError && err.body.error.code === 'conflict') {
        return 'needs_step_up' as const;
      }
      throw err;
    }
  });
}
