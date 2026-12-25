/**
 * Calls for the Manual-lane copy sheet (T-732 part 2), moved from apps/web/src/lib/copy-sheet-api.ts
 * (T-905). The sheet never carries an S3 value; one hidden answer is read back by `revealCopyField`
 * alone, which the API gates behind a fresh step-up (a grant rides in the caller's `Call`), the
 * shared hourly reveal budget and an audit row. Nothing here stores a value.
 */
import {
  ApiError,
  applicationsCopySheet,
  applicationsCopySheetField,
  callRoute,
  type CopySheetView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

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
  call: Call,
  applicationId: string,
): Promise<Outcome<CopySheetView | typeof NOT_MANUAL>> {
  return call((opts) =>
    notManualOr(() => callRoute(applicationsCopySheet, { params: { applicationId } }, opts)),
  );
}

/** One hidden answer's value. Needs a fresh step-up, otherwise `step_up_required`. */
export function revealCopyField(
  call: Call,
  applicationId: string,
  fieldId: string,
): Promise<Outcome<{ readonly value: string } | typeof NOT_MANUAL>> {
  return call((opts) =>
    notManualOr(async () => ({
      value: (
        await callRoute(applicationsCopySheetField, { params: { applicationId, fieldId } }, opts)
      ).value,
    })),
  );
}
