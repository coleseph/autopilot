/**
 * T-821 D8: a draft waits for the crawl to read the job's application form. A posting is stored
 * from its board's list first and its form is read afterwards, so an application can be queued
 * before the form is known. The draft workflow then checks again by itself (a durable sleep, one
 * minute doubling to thirty) and asks the person only after a day. An application under way puts
 * its posting at the front of the detail queue (`promoteWantedDetails`), so the usual wait is
 * minutes.
 */
import { applicationFormState, type DataAccess } from '@autopilot/db';
import { step } from '../workflows/steps.js';

export const FORM_WAIT_FIRST_MS = 60_000;
export const FORM_WAIT_STEP_MAX_MS = 30 * 60_000;
export const FORM_WAIT_MAX_MS = 24 * 3_600_000;
/** `applications.held_form_reading`: reported once when an application has waited this long. */
export const FORM_HELD_REPORT_MS = 3_600_000;

/**
 * `usable`: draft now (the form is read, or the system has none and the page is used).
 * `gone`: the posting's page is gone. `timed_out`: still being read after a day.
 * `missing`: no such application for this user.
 */
export type FormWait = 'usable' | 'gone' | 'timed_out' | 'missing';

export interface FormWaitDeps {
  readonly data: DataAccess;
  /** Durable inside a workflow (`DBOS.sleepms`). */
  readonly sleep: (ms: number) => Promise<void>;
  /** An application has been held over an hour by a form that is still being read. */
  readonly onHeld: () => void;
}

export async function waitForForm(
  deps: FormWaitDeps,
  ids: { readonly userId: string; readonly applicationId: string },
): Promise<FormWait> {
  let waited = 0;
  let delay = FORM_WAIT_FIRST_MS;
  let reported = false;
  for (;;) {
    const state = await step('form_state', () =>
      deps.data.withUserTx(ids.userId, (tx) =>
        applicationFormState(tx, ids.userId, ids.applicationId),
      ),
    );
    if (state === null) return 'missing';
    if (state === 'gone') return 'gone';
    if (state !== 'reading') return 'usable';
    if (waited >= FORM_WAIT_MAX_MS) return 'timed_out';
    if (!reported && waited >= FORM_HELD_REPORT_MS) {
      reported = true;
      deps.onHeld();
    }
    await deps.sleep(delay);
    waited += delay;
    delay = Math.min(delay * 2, FORM_WAIT_STEP_MAX_MS);
  }
}
