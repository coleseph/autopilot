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
  profilesList,
  profilesMakeDefault,
  type Profile,
} from '@autopilot/contracts';
import { callForm, type FormOutcome } from './form-api.js';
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
