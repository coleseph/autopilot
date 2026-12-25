/**
 * Server-side calls for the Manual-lane copy sheet (T-732 part 2). The calls live in
 * `@autopilot/app-client/copy-sheet`; web supplies its cookie transport through `call()`, and the
 * step-up cookie for a reveal. The sheet never carries an S3 value; one hidden answer is read back
 * by `revealCopyField` alone, which the API gates behind a fresh step-up and an audit row.
 */
import * as api from '@autopilot/app-client/copy-sheet';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export { NOT_MANUAL } from '@autopilot/app-client/copy-sheet';

export function loadCopySheet(
  deps: SupportApiDeps,
  applicationId: string,
): Promise<Outcome<api.CopySheetView | typeof api.NOT_MANUAL>> {
  return api.loadCopySheet((fn) => call(deps, fn), applicationId);
}

/** One hidden answer's value. Needs a fresh step-up, otherwise `step_up_required`. */
export function revealCopyField(
  deps: SupportApiDeps,
  applicationId: string,
  fieldId: string,
  stepUpCookie = '',
): Promise<Outcome<{ readonly value: string } | typeof api.NOT_MANUAL>> {
  return api.revealCopyField((fn) => call(deps, fn, stepUpCookie), applicationId, fieldId);
}
