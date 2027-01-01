/**
 * Server-side calls for the person's current employer (T-998). The calls live in
 * `@autopilot/app-client/current-employer`; web supplies its cookie transport through `call()`, and
 * the step-up cookie for the one save that may allow an employer the person excluded.
 */
import * as api from '@autopilot/app-client/current-employer';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadCurrentEmployer(
  deps: SupportApiDeps,
): Promise<Outcome<api.CurrentEmployerView>> {
  return api.loadCurrentEmployer((fn) => call(deps, fn));
}

/** `stepUp` null is the plain save; a cookie header is the step-up save. */
export function saveCurrentEmployer(
  deps: SupportApiDeps,
  body: api.CurrentEmployerBody,
  stepUp: string | null,
): Promise<Outcome<api.CurrentEmployerView | 'needs_step_up'>> {
  return api.saveCurrentEmployer((fn) => call(deps, fn, stepUp ?? ''), body, stepUp !== null);
}
