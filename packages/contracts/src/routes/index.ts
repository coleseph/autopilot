import {
  authCallback,
  authDevicesList,
  authDevicesRevoke,
  authExtensionPair,
  authExtensionRefresh,
  authExtensionToken,
  authLinkConfirm,
  authLinkDecline,
  authMe,
  authSessionsList,
  authSessionsRevoke,
  authSessionsRevokeOthers,
  authSignIn,
  authSignOut,
  authStepUpChallenge,
  authStepUpVerify,
} from './auth';
import { experienceImportsCreate, experienceImportsGet } from './experience';
import { filesComplete, filesCreateUpload, filesDownload } from './files';
import { healthLive, healthReady } from './health';
import { openapiDoc } from './openapi';
import {
  supportActivity,
  supportGrantsCreate,
  supportGrantsList,
  supportGrantsRevoke,
} from './support';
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
import { privacyDeletionCancel, privacyDeletionRequest, privacyDeletionStatus } from './privacy';
import { answersList, answersPut, selfIdGet, selfIdPut, selfIdStatus } from './answers';
import { onboardingGet, onboardingRecordStep } from './onboarding';
import { preferencesGet, preferencesPut } from './preferences';
import { voiceBannedPut, voiceGet, voiceSamplesDelete, voiceSamplesPut } from './voice';

/** Every endpoint, keyed by contract id. Add new route contracts here; the client and OpenAPI follow. */
export const routes = {
  'experience.importsCreate': experienceImportsCreate,
  'experience.importsGet': experienceImportsGet,
  'files.createUpload': filesCreateUpload,
  'files.complete': filesComplete,
  'files.download': filesDownload,
  'health.live': healthLive,
  'health.ready': healthReady,
  'meta.openapi': openapiDoc,
  'preferences.get': preferencesGet,
  'preferences.put': preferencesPut,
  'privacy.requestDeletion': privacyDeletionRequest,
  'privacy.cancelDeletion': privacyDeletionCancel,
  'privacy.deletionStatus': privacyDeletionStatus,
  'answers.list': answersList,
  'answers.put': answersPut,
  'selfId.status': selfIdStatus,
  'selfId.get': selfIdGet,
  'selfId.put': selfIdPut,
  'onboarding.get': onboardingGet,
  'onboarding.recordStep': onboardingRecordStep,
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
  'auth.sign_in': authSignIn,
  'auth.callback': authCallback,
  'auth.me': authMe,
  'auth.sign_out': authSignOut,
  'auth.sessions_list': authSessionsList,
  'auth.sessions_revoke': authSessionsRevoke,
  'auth.sessions_revoke_others': authSessionsRevokeOthers,
  'auth.step_up_challenge': authStepUpChallenge,
  'auth.step_up_verify': authStepUpVerify,
  'auth.link_confirm': authLinkConfirm,
  'auth.link_decline': authLinkDecline,
  'auth.extension_pair': authExtensionPair,
  'auth.extension_token': authExtensionToken,
  'auth.extension_refresh': authExtensionRefresh,
  'auth.devices_list': authDevicesList,
  'auth.devices_revoke': authDevicesRevoke,
  'support.grants_create': supportGrantsCreate,
  'support.grants_list': supportGrantsList,
  'support.grants_revoke': supportGrantsRevoke,
  'support.activity': supportActivity,
} as const;

export type RouteId = keyof typeof routes;
