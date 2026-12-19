import { R1 } from './helpers';
import type { RouteFixture } from './authz-matrix';

/** A fixture per non-public route. The matrix test fails when a new route has none. */
const P = { profileId: R1 };
const OVERRIDE = { profileId: R1, intentKey: 'salary_expectation' };
export const fixtures: Record<string, RouteFixture> = {
  'support.grants_create': { body: { scopes: ['account'], duration: '1h' } },
  'support.grants_list': {},
  'support.grants_revoke': { params: { grantId: R1 } },
  'support.activity': {},
  'preferences.get': { params: P },
  'preferences.put': { params: P, body: { compFloor: 100000 } },
  'privacy.requestDeletion': { body: { confirm: 'DELETE' } },
  'privacy.cancelDeletion': {},
  'privacy.deletionStatus': {},
  'answers.list': {},
  'answers.put': { params: { intentKey: 'work_authorization_us' }, body: { value: 'yes' } },
  'selfId.status': {},
  'selfId.get': { params: { intentKey: 'eeo_gender' } },
  'selfId.put': { params: { intentKey: 'eeo_gender' }, body: { choices: ['decline'] } },
  'onboarding.get': {},
  'onboarding.recordStep': { params: { step: 'titles' }, body: { outcome: 'done' } },
  'experience.importsCreate': { body: { fileId: R1 } },
  'experience.importsGet': { params: { importId: R1 } },
  'experience.get': {},
  'experience.factSource': { params: { factId: R1 } },
  'experience.factUpdate': { params: { factId: R1 }, body: { verified: true } },
  'experience.factDelete': { params: { factId: R1 } },
  'experience.factCreate': { body: { itemId: null, text: 'Shipped it' } },
  'experience.itemCreate': { body: { title: 'Engineer' } },
  'experience.itemUpdate': { params: { itemId: R1 }, body: { title: 'Senior engineer' } },
  'experience.itemDelete': { params: { itemId: R1 } },
  'voice.get': {},
  'voice.putBannedPhrases': { body: { phrases: ['synergy'] } },
  'voice.putSamples': { body: { samples: ['x'.repeat(60)] } },
  'voice.deleteSamples': {},
  'profiles.list': {},
  'profiles.create': { body: { name: 'Backend' } },
  'profiles.get': { params: P },
  'profiles.update': { params: P, body: { name: 'Renamed' } },
  'profiles.duplicate': { params: P },
  'profiles.archive': { params: P },
  'profiles.makeDefault': { params: P },
  'profiles.putTitles': { params: P, body: { titles: [] } },
  'profiles.putOverride': { params: OVERRIDE, body: { value: '150000' } },
  'profiles.deleteOverride': { params: OVERRIDE },
  'profiles.resolved': { params: P },
  'auth.me': {},
  'auth.sign_out': {},
  'auth.sessions_list': {},
  'auth.sessions_revoke': { params: { sessionId: R1 } },
  'auth.sessions_revoke_others': {},
  'auth.step_up_challenge': {},
  'auth.step_up_verify': { body: { challengeId: 'c', code: '123456' }, passStatus: 400 },
  'auth.link_confirm': {},
  'auth.link_decline': {},
  'auth.extension_pair': {
    body: { codeChallenge: 'A'.repeat(43), deviceLabel: 'Test device' },
  },
  'auth.devices_list': {},
  'auth.devices_revoke': { params: { pairingId: R1 } },
  // Gmail routes run against fakeGmail (not configured): 404 is a pass once authz let them in.
  'inbox.gmail_status': {},
  'inbox.gmail_connect_start': { passStatus: 404 },
  'inbox.gmail_connect_complete': { body: { code: 'c', state: 's' }, passStatus: 404 },
  'inbox.gmail_mode_put': { body: { mode: 'active' }, passStatus: 404 },
  'inbox.gmail_activity': {},
  'inbox.gmail_undo': { params: { eventId: R1 }, passStatus: 404 },
  'inbox.gmail_disconnect': {},
  // Public routes the matrix also calls; they only need inputs that pass validation.
  'auth.callback': { query: { code: 'c', state: 's' }, passStatus: 400 },
  // The push token is verified by the handler, so a matrix caller gets 401.
  'inbox.gmail_push': {
    body: { message: { data: 'e30', messageId: '1' }, subscription: 's' },
    passStatus: 401,
  },
  'auth.extension_token': {
    body: { code: 'x'.repeat(20), codeVerifier: 'v'.repeat(43) },
    passStatus: 400,
  },
  'auth.extension_refresh': { body: { refreshToken: 'ap_rt_' + 'y'.repeat(40) }, passStatus: 401 },
  'files.createUpload': {
    body: {
      purpose: 'resume',
      filename: 'cv.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1000,
    },
  },
  'files.complete': { params: { id: R1 } },
  'files.download': { params: { id: R1 } },
};

export const demoFixtures: Record<string, RouteFixture> = {
  'widgets.me': {},
  'widgets.get': { params: { widgetId: R1 } },
  'widgets.create': { body: { name: 'n' } },
};
