/**
 * Calls for the list of employers' replies (T-1015). The API scopes every row to the signed-in person.
 * Nothing here reads a message: a row carries its category, the sender's domain and where it stands.
 */
import { callRoute, jobMailList, type JobMailItem } from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import { LIST_PAGE_SIZE } from '../page-size.js';

export type { JobMailItem };

export function loadJobMail(call: Call): Promise<Outcome<readonly JobMailItem[]>> {
  return call(
    async (opts) =>
      (await callRoute(jobMailList, { query: { limit: LIST_PAGE_SIZE } }, opts)).items,
  );
}
