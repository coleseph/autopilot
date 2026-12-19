import { healthLive, healthReady } from './health';
import { openapiDoc } from './openapi';
import {
  profilesArchive,
  profilesCreate,
  profilesDuplicate,
  profilesGet,
  profilesList,
  profilesMakeDefault,
  profilesOverridesDelete,
  profilesOverridesPut,
  profilesResolved,
  profilesTitlesPut,
  profilesUpdate,
} from './profiles';

/** Every endpoint, keyed by contract id. Add new route contracts here; the client and OpenAPI follow. */
export const routes = {
  'health.live': healthLive,
  'health.ready': healthReady,
  'meta.openapi': openapiDoc,
  'profiles.list': profilesList,
  'profiles.create': profilesCreate,
  'profiles.get': profilesGet,
  'profiles.update': profilesUpdate,
  'profiles.duplicate': profilesDuplicate,
  'profiles.archive': profilesArchive,
  'profiles.makeDefault': profilesMakeDefault,
  'profiles.putTitles': profilesTitlesPut,
  'profiles.putOverride': profilesOverridesPut,
  'profiles.deleteOverride': profilesOverridesDelete,
  'profiles.resolved': profilesResolved,
} as const;

export type RouteId = keyof typeof routes;
