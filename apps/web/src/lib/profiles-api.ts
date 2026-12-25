/**
 * Server-side calls for the Profiles screens (T-721). The calls live in
 * `@autopilot/app-client/profiles`; web supplies its cookie transport through `call()`. Ownership
 * and every limit are decided by the API.
 */
import * as api from '@autopilot/app-client/profiles';
import type { Preferences, TitleSearchResult } from '@autopilot/contracts';
import type { FormOutcome } from './form-api.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { ProfileAction } from '@autopilot/app-client/profiles';

export function loadProfiles(
  deps: ApiDeps,
  includeArchived: boolean,
): Promise<Outcome<readonly api.Profile[]>> {
  return api.loadProfiles((fn) => call(deps, fn), includeArchived);
}

export function createProfile(
  deps: ApiDeps,
  input: api.NewProfile,
): Promise<FormOutcome<api.Profile>> {
  return api.createProfile((fn) => call(deps, fn), input);
}

export function runProfileAction(
  deps: ApiDeps,
  action: api.ProfileAction,
  profileId: string,
): Promise<FormOutcome<api.Profile>> {
  return api.runProfileAction((fn) => call(deps, fn), action, profileId);
}

export function loadProfile(deps: ApiDeps, profileId: string): Promise<Outcome<api.Profile>> {
  return api.loadProfile((fn) => call(deps, fn), profileId);
}

export function updateProfile(
  deps: ApiDeps,
  profileId: string,
  input: api.ProfileSettings,
): Promise<FormOutcome<api.Profile>> {
  return api.updateProfile((fn) => call(deps, fn), profileId, input);
}

export function saveTitles(
  deps: ApiDeps,
  profileId: string,
  titleIds: readonly string[],
): Promise<FormOutcome<api.Profile>> {
  return api.saveTitles((fn) => call(deps, fn), profileId, titleIds);
}

export function searchTitles(deps: ApiDeps, q: string): Promise<Outcome<TitleSearchResult>> {
  return api.searchTitles((fn) => call(deps, fn), q);
}

export function loadPreferences(deps: ApiDeps, profileId: string): Promise<Outcome<Preferences>> {
  return api.loadPreferences((fn) => call(deps, fn), profileId);
}

export function savePreferences(
  deps: ApiDeps,
  profileId: string,
  body: api.PreferencesBody,
): Promise<FormOutcome<Preferences>> {
  return api.savePreferences((fn) => call(deps, fn), profileId, body);
}

export function loadResolved(deps: ApiDeps, profileId: string): Promise<Outcome<api.Resolved>> {
  return api.loadResolved((fn) => call(deps, fn), profileId);
}

export function putOverride(
  deps: ApiDeps,
  profileId: string,
  intentKey: string,
  value: string,
): Promise<FormOutcome<unknown>> {
  return api.putOverride((fn) => call(deps, fn), profileId, intentKey, value);
}

export function deleteOverride(
  deps: ApiDeps,
  profileId: string,
  intentKey: string,
): Promise<FormOutcome<unknown>> {
  return api.deleteOverride((fn) => call(deps, fn), profileId, intentKey);
}
