/**
 * Calls for the Profiles screens (T-721): list, create, duplicate, archive and make default, the
 * settings, titles, preferences and per-intent overrides. Moved from apps/web/src/lib/profiles-api.ts
 * (T-905). Ownership and every limit are decided by the API; failures are closed outcomes.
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
import type { Call } from '../call.js';
import { callForm, type FormOutcome } from '../form.js';
import type { Outcome } from '../outcome.js';
import type { PreferencesBody } from './preferences.js';

export type { Profile };

export function loadProfiles(
  call: Call,
  includeArchived: boolean,
): Promise<Outcome<readonly Profile[]>> {
  return call(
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

export function createProfile(call: Call, input: NewProfile): Promise<FormOutcome<Profile>> {
  return callForm(call, (opts) =>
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
  call: Call,
  action: ProfileAction,
  profileId: string,
): Promise<FormOutcome<Profile>> {
  return callForm(call, (opts) => callRoute(ACTIONS[action], { params: { profileId } }, opts));
}

export function loadProfile(call: Call, profileId: string): Promise<Outcome<Profile>> {
  return call((opts) => callRoute(profilesGet, { params: { profileId } }, opts));
}

export interface ProfileSettings {
  readonly name: string;
  /** Left out when the person did not change it (a profile on `auto` keeps it; only web sets that). */
  readonly autonomy?: 'manual' | 'one_tap' | null;
  readonly dailyCap: number | null;
  readonly weeklyCap: number | null;
  readonly fitThreshold: number | null;
  readonly contactEmailOverride: string | null;
}

/** Saves the whole settings form: a blank optional field clears the setting (null). */
export function updateProfile(
  call: Call,
  profileId: string,
  input: ProfileSettings,
): Promise<FormOutcome<Profile>> {
  return callForm(call, (opts) =>
    callRoute(profilesUpdate, { params: { profileId }, body: input }, opts),
  );
}

export function saveTitles(
  call: Call,
  profileId: string,
  titleIds: readonly string[],
): Promise<FormOutcome<Profile>> {
  return callForm(call, (opts) =>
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

export function searchTitles(call: Call, q: string): Promise<Outcome<TitleSearchResult>> {
  return call((opts) => callRoute(catalogTitlesSearch, { query: { q } }, opts));
}

export function loadPreferences(call: Call, profileId: string): Promise<Outcome<Preferences>> {
  return call(async (opts) => {
    const p: Omit<Preferences, 'workTypes' | 'careerStage' | 'graduation'> &
      Partial<Pick<Preferences, 'workTypes' | 'careerStage' | 'graduation'>> = await callRoute(
      preferencesGet,
      { params: { profileId } },
      opts,
    );
    // T-869, T-854: an API from before these fields does not send them, and responses are not parsed.
    return {
      ...p,
      workTypes: p.workTypes ?? [],
      careerStage: p.careerStage ?? null,
      graduation: p.graduation ?? null,
    };
  });
}

export function savePreferences(
  call: Call,
  profileId: string,
  body: PreferencesBody,
): Promise<FormOutcome<Preferences>> {
  return callForm(call, (opts) => callRoute(preferencesPut, { params: { profileId }, body }, opts));
}

export type Resolved = Awaited<ReturnType<typeof callRoute<typeof profilesResolved>>>;

export function loadResolved(call: Call, profileId: string): Promise<Outcome<Resolved>> {
  return call((opts) => callRoute(profilesResolved, { params: { profileId } }, opts));
}

export function putOverride(
  call: Call,
  profileId: string,
  intentKey: string,
  value: string,
): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) =>
    callRoute(profilesOverridesPut, { params: { profileId, intentKey }, body: { value } }, opts),
  );
}

export function deleteOverride(
  call: Call,
  profileId: string,
  intentKey: string,
): Promise<FormOutcome<unknown>> {
  return callForm(call, (opts) =>
    callRoute(profilesOverridesDelete, { params: { profileId, intentKey } }, opts),
  );
}
