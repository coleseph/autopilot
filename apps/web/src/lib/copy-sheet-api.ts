/**
 * Server-side calls for the Manual-lane copy sheet (T-732 part 2). The sheet never carries an S3
 * value; one hidden answer is read back by `revealCopyField` alone, which the API gates behind a
 * fresh step-up, the shared hourly reveal budget and an audit row. Nothing here stores a value.
 */
import {
  ApiError,
  applicationsCopySheet,
  applicationsCopySheetField,
  callRoute,
  type CopySheetView,
} from '@autopilot/contracts';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { CopySheetView };

/** The API answered 409: the application is not in the Manual lane's `manual_prep` state. */
export const NOT_MANUAL = 'not_manual' as const;

const notManualOr = async <T>(run: () => Promise<T>): Promise<T | typeof NOT_MANUAL> => {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ApiError && err.body.error.code === 'conflict') return NOT_MANUAL;
    throw err;
  }
};

export function loadCopySheet(
  deps: SupportApiDeps,
  applicationId: string,
): Promise<Outcome<CopySheetView | typeof NOT_MANUAL>> {
  return call(deps, (opts) =>
    notManualOr(() => callRoute(applicationsCopySheet, { params: { applicationId } }, opts)),
  );
}

/** One hidden answer's value. Needs a fresh step-up, otherwise `step_up_required`. */
export function revealCopyField(
  deps: SupportApiDeps,
  applicationId: string,
  fieldId: string,
  stepUpCookie = '',
): Promise<Outcome<{ readonly value: string } | typeof NOT_MANUAL>> {
  return call(
    deps,
    (opts) =>
      notManualOr(async () => ({
        value: (
          await callRoute(applicationsCopySheetField, { params: { applicationId, fieldId } }, opts)
        ).value,
      })),
    stepUpCookie,
  );
}
