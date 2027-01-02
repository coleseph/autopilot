import type { RouteFixture } from './authz-matrix';
import { R1 } from './helpers';

/** The fixtures of sign-in, devices, Gmail, send attempts and files, split off for the file length budget (T-887). */
const SEND_TOKEN = `${R1}.${R1}.${'t'.repeat(43)}`;
const SEND_PAGE = {
  url: 'https://boards.greenhouse.io/acme/jobs/1',
  checkClass: 'none',
  signedIn: false,
  issueKinds: [],
};

export const accessFixtures: Record<string, RouteFixture> = {
  'auth.me': {},
  'client.events': {
    body: {
      events: [
        {
          name: 'app.start',
          at: 0,
          platform: 'ios',
          osMajor: 18,
          appVersion: '1.0.0',
          buildId: '0123456789ab',
          coldStartMs: 900,
          sample: 10,
        },
      ],
    },
    passStatus: 202,
  },
  'auth.sign_out': {},
  'auth.sessions_list': {},
  'auth.sessions_revoke': { params: { sessionId: R1 }, passStatusFor: { mobile: 404 } },
  'auth.sessions_revoke_others': {},
  'auth.step_up_challenge': {},
  'auth.step_up_verify': { body: { challengeId: 'c', code: '123456' }, passStatus: 400 },
  'auth.link_confirm': {},
  'auth.link_decline': {},
  'auth.extension_pair': {
    body: { codeChallenge: 'A'.repeat(43), deviceLabel: 'Test device' },
  },
  'auth.mobile_pair_start': {
    body: {
      codeChallenge: 'A'.repeat(43),
      redirectUri: 'https://app.autopilot.test/m/callback',
      deviceLabel: 'Test phone',
    },
  },
  'auth.devices_list': {},
  // The web owner revokes R1 first, so the mobile caller then finds it gone: 404 once authz let it
  // in. mobile-devices.test.ts covers the phone's own revoke and its step-up rule.
  'auth.devices_revoke': { params: { pairingId: R1 }, passStatusFor: { mobile: 404 } },
  // Gmail routes run against fakeGmail (not configured): 404 is a pass once authz let them in.
  'inbox.gmail_status': {},
  'inbox.gmail_connect_start': { passStatus: 404 },
  'inbox.gmail_connect_complete': { body: { code: 'c', state: 's' }, passStatus: 404 },
  // The phone's connect flow (T-926): the service is fakeGmail, so a caller authz let in gets 404.
  'inbox.gmail_connect_start_mobile': {
    body: { clientChallenge: 'A'.repeat(43) },
    passStatus: 404,
  },
  'inbox.gmail_flow_begin': { body: { ticket: 'A'.repeat(32) }, passStatus: 404 },
  'inbox.gmail_callback_stash': {
    body: { state: `m.${'A'.repeat(32)}`, code: 'c', flowCookie: 'A'.repeat(43) },
    passStatus: 404,
  },
  'inbox.gmail_connect_complete_mobile': {
    body: {
      state: `m.${'A'.repeat(32)}`,
      clientVerifier: 'A'.repeat(43),
      returnNonce: 'A'.repeat(43),
    },
    passStatus: 404,
  },
  'inbox.gmail_connect_cancel_mobile': { body: { state: `m.${'A'.repeat(32)}` }, passStatus: 404 },
  'inbox.gmail_mode_put': { body: { mode: 'active' }, passStatus: 404 },
  'inbox.gmail_activity': {},
  'inbox.gmail_undo': { params: { eventId: R1 }, passStatus: 404 },
  'inbox.gmail_disconnect': {},
  // Public routes the matrix also calls; they only need inputs that pass validation.
  'auth.callback': { query: { code: 'c', state: 's' }, passStatus: 400 },
  'auth.invite': { body: { code: 'ABCD-EFGH-IJKL' } },
  // The push token is verified by the handler, so a matrix caller gets 401.
  'inbox.gmail_push': {
    body: { message: { data: 'e30', messageId: '1' }, subscription: 's' },
    passStatus: 401,
  },
  // The attempt token is checked by the service, so a matrix caller gets 401.
  'auto_attempt.bundle': { passStatus: 401 },
  'auto_attempt.submit_intent': { body: { checkClass: 'none' }, passStatus: 401 },
  'auto_attempt.result': {
    body: { outcome: 'aborted', challenge: null, endHost: null, filled: 0, needsYou: 0, issues: 0 },
    passStatus: 401,
  },
  // T-957: the attempt token in the body is checked by the service.
  'extension_send.next': {},
  'extension_send.permit': { body: { token: SEND_TOKEN, page: SEND_PAGE }, passStatus: 401 },
  'extension_send.redeem': {
    body: { token: SEND_TOKEN, permit: 'p'.repeat(43), page: SEND_PAGE },
    passStatus: 401,
  },
  'extension_send.result': { body: { token: SEND_TOKEN, outcome: 'unclear' }, passStatus: 401 },
  'auth.extension_token': {
    body: { code: 'x'.repeat(20), codeVerifier: 'v'.repeat(43) },
    passStatus: 400,
  },
  'auth.extension_refresh': { body: { refreshToken: 'ap_rt_' + 'y'.repeat(40) }, passStatus: 401 },
  'auth.mobile_token': {
    body: {
      code: 'x'.repeat(20),
      codeVerifier: 'v'.repeat(43),
      installationId: R1,
      devicePublicJwk: { kty: 'EC', crv: 'P-256', x: 'A'.repeat(43), y: 'A'.repeat(43) },
    },
    passStatus: 400,
  },
  'auth.mobile_step_up_start': { body: { codeChallenge: 'A'.repeat(43) } },
  'auth.mobile_step_up_complete': {
    body: { ticket: 'A'.repeat(43), redirectUri: 'https://app.autopilot.test/m/callback' },
    passStatus: 400,
  },
  'auth.mobile_step_up': {
    body: { code: 'A'.repeat(43), codeVerifier: 'v'.repeat(43) },
    passStatus: 400,
  },
  'auth.mobile_refresh': { body: { refreshToken: 'ap_mrt_' + 'y'.repeat(40) }, passStatus: 401 },
  'files.createUpload': {
    body: {
      purpose: 'resume',
      filename: 'cv.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1000,
    },
  },
  'files.complete': { params: { id: R1 } },
  'files.get': { params: { id: R1 } },
  'files.download': { params: { id: R1 } },
};
