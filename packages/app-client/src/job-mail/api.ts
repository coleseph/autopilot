/**
 * Calls for the list of employers' replies (T-1015). The API scopes every row to the signed-in person.
 * Nothing here reads a message: a row carries its category, the sender's domain and where it stands.
 */
import {
  callRoute,
  jobMailList,
  jobMailOpen,
  type JobMailItem,
  type JobMailText,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import { LIST_PAGE_SIZE } from '../page-size.js';

export type { JobMailItem, JobMailText };

export function loadJobMail(call: Call): Promise<Outcome<readonly JobMailItem[]>> {
  return call(
    async (opts) =>
      (await callRoute(jobMailList, { query: { limit: LIST_PAGE_SIZE } }, opts)).items,
  );
}

/** One message as plain text; the API answers 404 when there is no copy to open or its 7 days are over. */
export function openJobMail(call: Call, id: string): Promise<Outcome<JobMailText>> {
  return call((opts) => callRoute(jobMailOpen, { params: { id } }, opts));
}
