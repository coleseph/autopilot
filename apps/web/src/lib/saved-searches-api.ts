/** Server-side calls for saved searches (T-963); the calls live in `@autopilot/app-client/saved-searches`. */
import * as api from '@autopilot/app-client/saved-searches';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export function loadSavedSearches(
  deps: SupportApiDeps,
): Promise<Outcome<readonly api.SavedSearchView[]>> {
  return api.loadSavedSearches((fn) => call(deps, fn));
}
export function createSavedSearch(
  deps: SupportApiDeps,
  body: api.SavedSearchCreate,
): Promise<Outcome<api.SavedSearchView>> {
  return api.createSavedSearch((fn) => call(deps, fn), body);
}
export function patchSavedSearch(
  deps: SupportApiDeps,
  id: string,
  body: api.SavedSearchPatch,
): Promise<Outcome<api.SavedSearchView>> {
  return api.patchSavedSearch((fn) => call(deps, fn), id, body);
}
export function deleteSavedSearch(
  deps: SupportApiDeps,
  id: string,
): Promise<Outcome<{ deleted: boolean }>> {
  return api.deleteSavedSearch((fn) => call(deps, fn), id);
}
