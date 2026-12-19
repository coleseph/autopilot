import { filesComplete, filesCreateUpload, filesDownload } from './files';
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
import { preferencesGet, preferencesPut } from './preferences';
import { voiceBannedPut, voiceGet, voiceSamplesDelete, voiceSamplesPut } from './voice';

/** Every endpoint, keyed by contract id. Add new route contracts here; the client and OpenAPI follow. */
export const routes = {
  'files.createUpload': filesCreateUpload,
  'files.complete': filesComplete,
  'files.download': filesDownload,
  'health.live': healthLive,
  'health.ready': healthReady,
  'meta.openapi': openapiDoc,
  'preferences.get': preferencesGet,
  'preferences.put': preferencesPut,
  'voice.get': voiceGet,
  'voice.putBannedPhrases': voiceBannedPut,
  'voice.putSamples': voiceSamplesPut,
  'voice.deleteSamples': voiceSamplesDelete,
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
