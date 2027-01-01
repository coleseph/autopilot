/**
 * Calls for saved searches (T-963): list, create, change and delete. The website uses them today;
 * the phone follows with the same four. The name and the filters are S2, so they travel in these
 * bodies only and never in an address.
 */
import {
  callRoute,
  savedSearchesCreate,
  savedSearchesDelete,
  savedSearchesList,
  savedSearchesPatch,
  type SavedSearchCreate,
  type SavedSearchPatch,
  type SavedSearchView,
} from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';

export type { SavedSearchCreate, SavedSearchPatch, SavedSearchView };

export function loadSavedSearches(call: Call): Promise<Outcome<readonly SavedSearchView[]>> {
  return call(async (opts) => (await callRoute(savedSearchesList, undefined, opts)).items);
}

export function createSavedSearch(
  call: Call,
  body: SavedSearchCreate,
): Promise<Outcome<SavedSearchView>> {
  return call((opts) => callRoute(savedSearchesCreate, { body }, opts));
}

export function patchSavedSearch(
  call: Call,
  id: string,
  body: SavedSearchPatch,
): Promise<Outcome<SavedSearchView>> {
  return call((opts) => callRoute(savedSearchesPatch, { params: { id }, body }, opts));
}

export function deleteSavedSearch(call: Call, id: string): Promise<Outcome<{ deleted: boolean }>> {
  return call((opts) => callRoute(savedSearchesDelete, { params: { id } }, opts));
}
