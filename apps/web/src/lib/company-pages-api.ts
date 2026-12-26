/**
 * Server-side calls for adding a company careers page (T-951). The calls live in
 * `@autopilot/app-client/company-pages`; web supplies its cookie transport through `call()`.
 */
import * as api from '@autopilot/app-client/company-pages';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type { CompanyPageRequest } from '@autopilot/app-client/company-pages';

export function loadCompanyPages(
  deps: SupportApiDeps,
): Promise<Outcome<readonly api.CompanyPageRequest[]>> {
  return api.loadCompanyPages((fn) => call(deps, fn));
}

export function addCompanyPage(
  deps: SupportApiDeps,
  input: { readonly company: string; readonly url: string },
): Promise<Outcome<api.CompanyPageRequest>> {
  return api.addCompanyPage((fn) => call(deps, fn), input);
}
