/**
 * Server-side calls for the Profiles screens (T-721): list, create, duplicate, archive and make
 * default. Ownership and every limit are decided by the API; this file only carries the visitor's
 * own cookies and CSRF token (callForm) and returns closed outcomes.
 */
import {
  callRoute,
  profilesArchive,
  profilesCreate,
  profilesDuplicate,
  preferencesGet,
  preferencesPut,
  profilesGet,
  profilesOverridesDelete,
  profilesOverridesPut,
  profilesResolved,
  profilesList,
  profilesMakeDefault,
  profilesTitlesPut,
  profilesUpdate,
  catalogTitlesSearch,
  type Preferences,
  type Profile,
  type TitleSearchResult,
} from '@autopilot/contracts';
import { callForm, type FormOutcome } from './form-api.js';
import type { PreferencesBody } from './preferences-view.js';
import { call, type Outcome, type SupportApiDeps } from './support-api.js';

export type ApiDeps = SupportApiDeps;
export type { Profile };

export function loadProfiles(
  deps: ApiDeps,
  includeArchived: boolean,
): Promise<Outcome<readonly Profile[]>> {
  return call(
    deps,
    async (opts) =>
      (
        await callRoute(
          profilesList,
          { query: includeArchived ? { includeArchived: 'true' } : {} },
          opts,
        )
      ).items,
  );
}

export interface NewProfile {
  readonly name: string;
  readonly autonomy?: 'manual' | 'one_tap';
  readonly dailyCap?: number;
  readonly weeklyCap?: number;
}

export function createProfile(deps: ApiDeps, input: NewProfile): Promise<FormOutcome<Profile>> {
  return callForm(deps, (opts) =>
    callRoute(
      profilesCreate,
      {
        body: {
          name: input.name,
          ...(input.autonomy === undefined ? {} : { autonomy: input.autonomy }),
          ...(input.dailyCap === undefined ? {} : { dailyCap: input.dailyCap }),
          ...(input.weeklyCap === undefined ? {} : { weeklyCap: input.weeklyCap }),
        },
      },
      opts,
    ),
  );
}

export type ProfileAction = 'duplicate' | 'archive' | 'make_default';

const ACTIONS = {
  duplicate: profilesDuplicate,
  archive: profilesArchive,
  make_default: profilesMakeDefault,
} as const;

export function runProfileAction(
  deps: ApiDeps,
  action: ProfileAction,
  profileId: string,
): Promise<FormOutcome<Profile>> {
  return callForm(deps, (opts) => callRoute(ACTIONS[action], { params: { profileId } }, opts));
}

export function loadProfile(deps: ApiDeps, profileId: string): Promise<Outcome<Profile>> {
  return call(deps, (opts) => callRoute(profilesGet, { params: { profileId } }, opts));
}

export interface ProfileSettings {
  readonly name: string;
  readonly autonomy: 'manual' | 'one_tap' | null;
  readonly dailyCap: number | null;
  readonly weeklyCap: number | null;
  readonly fitThreshold: number | null;
  readonly contactEmailOverride: string | null;
}

/** Saves the whole settings form: a blank optional field clears the setting (null). */
export function updateProfile(
  deps: ApiDeps,
  profileId: string,
  input: ProfileSettings,
): Promise<FormOutcome<Profile>> {
  return callForm(deps, (opts) =>
    callRoute(profilesUpdate, { params: { profileId }, body: input }, opts),
  );
}

export function saveTitles(
  deps: ApiDeps,
  profileId: string,
  titleIds: readonly string[],
): Promise<FormOutcome<Profile>> {
  return callForm(deps, (opts) =>
    callRoute(
      profilesTitlesPut,
      {
        params: { profileId },
        body: { titles: titleIds.map((titleId, priority) => ({ titleId, priority })) },
      },
      opts,
    ),
  );
}

export function searchTitles(deps: ApiDeps, q: string): Promise<Outcome<TitleSearchResult>> {
  return call(deps, (opts) => callRoute(catalogTitlesSearch, { query: { q } }, opts));
}

export function loadPreferences(deps: ApiDeps, profileId: string): Promise<Outcome<Preferences>> {
  return call(deps, (opts) => callRoute(preferencesGet, { params: { profileId } }, opts));
}

export function savePreferences(
  deps: ApiDeps,
  profileId: string,
  body: PreferencesBody,
): Promise<FormOutcome<Preferences>> {
  return callForm(deps, (opts) => callRoute(preferencesPut, { params: { profileId }, body }, opts));
}

export type Resolved = Awaited<ReturnType<typeof callRoute<typeof profilesResolved>>>;

export function loadResolved(deps: ApiDeps, profileId: string): Promise<Outcome<Resolved>> {
  return call(deps, (opts) => callRoute(profilesResolved, { params: { profileId } }, opts));
}

export function putOverride(
  deps: ApiDeps,
  profileId: string,
  intentKey: string,
  value: string,
): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) =>
    callRoute(profilesOverridesPut, { params: { profileId, intentKey }, body: { value } }, opts),
  );
}

export function deleteOverride(
  deps: ApiDeps,
  profileId: string,
  intentKey: string,
): Promise<FormOutcome<unknown>> {
  return callForm(deps, (opts) =>
    callRoute(profilesOverridesDelete, { params: { profileId, intentKey } }, opts),
  );
}
