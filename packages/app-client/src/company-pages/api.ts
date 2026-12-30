/**
 * Calls for adding a company careers page (T-951). The API only records the request; a worker checks
 * the page and the answer shows up in the list, so a screen lists after it adds.
 */
import {
  callRoute,
  companyPagesCreate,
  companyPagesList,
  type CompanyPageRequest,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { CompanyPageRequest };

export function loadCompanyPages(call: Call): Promise<Outcome<readonly CompanyPageRequest[]>> {
  return call(async (opts) => (await callRoute(companyPagesList, undefined, opts)).requests);
}

export function addCompanyPage(
  call: Call,
  input: { readonly company: string; readonly url: string },
): Promise<Outcome<CompanyPageRequest>> {
  return call((opts) => callRoute(companyPagesCreate, { body: input }, opts));
}
