import { z } from 'zod';
import {
  DevicePublicJwk,
  MobilePlatform,
  DeviceSummary,
  ExtensionTokenPair,
  SessionSummary,
  StepUpMethod,
} from '../auth';
import { Id, strict } from '../common';
import { defineContract, withMobile, type CandidateAudience } from '../route';

const WEB = ['web'] as CandidateAudience[];
// Every signed-in auth route is `externalIo`: its handler calls the identity provider and writes
// through the auth stores, which open their own transactions. Run inside the route's user
// transaction they nested and failed (TenantScopeError; T-728 found it at step-up verify).
const ok = z.object({ ok: z.literal(true) });

/**
 * The only page outside the app that browser sign-in may redirect to (ASVS V3.7.2): the WorkOS
 * AuthKit authorize endpoint, matched on exact origin and path by apps/web/src/lib/auth-flow.ts.
 * The WorkOS SDK builds it from its default host; apps/api/test/auth/asvs-auth.test.ts pins that the
 * real provider still produces it. A custom AuthKit domain is a reviewed change here, never config.
 */
export { WORKOS_AUTHORIZE_URL } from '../workos';

export const authSignIn = defineContract({
  id: 'auth.sign_in',
  method: 'GET',
  path: '/v1/auth/sign-in',
  query: strict({
    stepUp: z.enum(['true']).optional(),
    /**
     * T-902: the sign-in starts from a phone hand-off page (/m/pair, /m/step-up) with no web session,
     * so the web ends the session it creates once the code is issued (T-901 section 2.3).
     */
    flow: z.enum(['mobile']).optional(),
  }),
  response: z.object({ authorizationUrl: z.string() }),
  auth: { kind: 'public' },
  rateLimit: 'auth',
});

/**
 * T-991: remembers an invitation code for the sign-in that follows. It answers the same for any
 * code, so it tells a guesser nothing; only creating an account spends or refuses one.
 */
export const authInvite = defineContract({
  id: 'auth.invite',
  method: 'POST',
  path: '/v1/auth/invite',
  body: strict({ code: z.string().min(1).max(64) }),
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'public' },
  rateLimit: 'auth',
});

export const authCallback = defineContract({
  id: 'auth.callback',
  method: 'GET',
  path: '/v1/auth/callback',
  query: strict({ code: z.string().min(1).max(512), state: z.string().min(1).max(256) }),
  response: z.object({
    status: z.enum([
      'signed_in',
      'step_up_complete',
      'totp_required',
      'link_pending',
      /** T-991: a new person, no live invitation, and sign-up is closed. Nothing was stored. */
      'invite_required',
    ]),
    /** This browser's visitor said things before signing in: show them on the keep page (T-869). */
    keep: z.boolean().default(false),
  }),
  auth: { kind: 'public' },
  rateLimit: 'auth',
});

export const authMe = defineContract({
  id: 'auth.me',
  method: 'GET',
  path: '/v1/auth/me',
  response: z.object({
    userId: Id,
    audience: z.enum(['web', 'extension', 'mobile']),
    stepUpFresh: z.boolean(),
    linkPending: z.boolean(),
    /** The profile first name for the shell label; absent when the provider has none. */
    displayName: z.string().min(1).max(60).optional(),
    /**
     * AI consent (T-924). `ask` is true when the user has no answer or answered an older disclosure:
     * the client shows the consent sheet once. `aiAllowed` is the flag every AI feature reads: a
     * grant at the current version.
     */
    aiConsent: z.object({
      ask: z.boolean(),
      answer: z.enum(['granted', 'declined']).nullable(),
      version: z.number().int().min(1),
    }),
    aiAllowed: z.boolean(),
    /**
     * The send approval (T-955 D4): `ask` is true when the person has not decided at the current text
     * version, so web and the app ask once after a version bump. Optional for older servers and fakes.
     */
    sendApproval: z
      .object({
        ask: z.boolean(),
        status: z.enum(['none', 'active', 'withdrawn', 'outdated']),
      })
      .optional(),
  }),
  auth: { kind: 'authenticated', audiences: ['web', 'extension', 'mobile'] },
  // externalIo (T-103, #493): the auth stores open their own transactions, so no route transaction
  // may be open around the handler. It reads the AI consent answer in its own short transaction.
  externalIo: true,
  // Its own class (T-801): the web server looks the session up on every page render and action.
  rateLimit: 'session',
});

export const authSignOut = defineContract({
  id: 'auth.sign_out',
  method: 'POST',
  path: '/v1/auth/sign-out',
  response: ok,
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  rateLimit: 'auth',
});

export const authSessionsList = defineContract({
  id: 'auth.sessions_list',
  method: 'GET',
  path: '/v1/auth/sessions',
  response: z.object({ items: z.array(SessionSummary) }),
  auth: withMobile({ kind: 'authenticated', audiences: WEB }),
  externalIo: true,
});

export const authSessionsRevoke = defineContract({
  id: 'auth.sessions_revoke',
  method: 'DELETE',
  path: '/v1/auth/sessions/:sessionId',
  params: strict({ sessionId: z.string().min(1).max(128) }),
  response: ok,
  auth: withMobile({ kind: 'owner', audiences: WEB, resource: 'session', idParam: 'sessionId' }),
  externalIo: true,
  rateLimit: 'auth',
});

export const authSessionsRevokeOthers = defineContract({
  id: 'auth.sessions_revoke_others',
  method: 'POST',
  path: '/v1/auth/sessions/revoke-others',
  response: z.object({ revoked: z.number().int() }),
  auth: withMobile({ kind: 'authenticated', audiences: WEB }),
  externalIo: true,
  stepUp: true,
  rateLimit: 'auth',
});

export const authStepUpChallenge = defineContract({
  id: 'auth.step_up_challenge',
  method: 'POST',
  path: '/v1/auth/step-up/challenge',
  response: z.object({ challengeId: z.string() }),
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  rateLimit: 'auth',
});

export const authStepUpVerify = defineContract({
  id: 'auth.step_up_verify',
  method: 'POST',
  path: '/v1/auth/step-up/verify',
  body: strict({ challengeId: z.string().min(1).max(128), code: z.string().regex(/^\d{6}$/) }),
  response: z.object({ method: StepUpMethod }),
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  rateLimit: 'auth',
});

export const authLinkConfirm = defineContract({
  id: 'auth.link_confirm',
  method: 'POST',
  path: '/v1/auth/link/confirm',
  response: ok,
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  stepUp: true,
  rateLimit: 'auth',
});

export const authLinkDecline = defineContract({
  id: 'auth.link_decline',
  method: 'POST',
  path: '/v1/auth/link/decline',
  response: ok,
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  rateLimit: 'auth',
});

export const authExtensionPair = defineContract({
  id: 'auth.extension_pair',
  method: 'POST',
  path: '/v1/auth/extension/pair',
  body: strict({
    codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    deviceLabel: z.string().trim().min(1).max(80),
  }),
  response: z.object({ code: z.string(), expiresIn: z.number().int() }),
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  stepUp: true,
  rateLimit: 'auth',
});

export const authExtensionToken = defineContract({
  id: 'auth.extension_token',
  method: 'POST',
  path: '/v1/auth/extension/token',
  body: strict({
    code: z.string().min(16).max(128),
    codeVerifier: z.string().min(43).max(128),
    /** Random id of this extension install (T-726); a re-pair from it replaces the old pairing. */
    installationId: z.uuid().optional(),
  }),
  response: ExtensionTokenPair,
  auth: { kind: 'public' },
  rateLimit: 'auth',
});

export const authExtensionRefresh = defineContract({
  id: 'auth.extension_refresh',
  method: 'POST',
  path: '/v1/auth/extension/refresh',
  body: strict({ refreshToken: z.string().min(32).max(256) }),
  response: ExtensionTokenPair,
  auth: { kind: 'public' },
  rateLimit: 'auth',
});

/**
 * Mobile pairing, step 1 (T-901 section 2.2): the web session approves a phone. Not a step-up
 * route: it needs a sign-in no older than MOBILE_PAIRING_MAX_AUTH_AGE_S (MFA is required at
 * sign-in), and the app's step-up routes still need their own fresh step-up.
 */
export const authMobilePairStart = defineContract({
  id: 'auth.mobile_pair_start',
  method: 'POST',
  path: '/v1/auth/mobile/pair/start',
  body: strict({
    codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    /** Must be one of the API's MOBILE_REDIRECT_URIS exactly (T-901 T7). */
    redirectUri: z.url({ protocol: /^https$/ }).max(200),
    deviceLabel: z.string().trim().min(1).max(80),
  }),
  response: z.object({ code: z.string(), expiresIn: z.number().int() }),
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  rateLimit: 'auth',
});

/** Mobile pairing, step 2: the app trades the code, its PKCE verifier and its device key for tokens. */
export const authMobileToken = defineContract({
  id: 'auth.mobile_token',
  method: 'POST',
  path: '/v1/auth/mobile/token',
  body: strict({
    code: z.string().min(16).max(128),
    codeVerifier: z.string().min(43).max(128),
    /** Random id of this app install; a re-pair from it replaces the old pairing. */
    installationId: z.uuid(),
    devicePublicJwk: DevicePublicJwk,
    /** What this phone runs, for the device list (T-931). Optional so an older build still pairs. */
    platform: MobilePlatform.optional(),
  }),
  response: ExtensionTokenPair,
  auth: { kind: 'public' },
  rateLimit: 'auth',
});

/** Rotates a mobile refresh token. Needs the `DPoP` proof header signed by the device key (T2b). */
export const authMobileRefresh = defineContract({
  id: 'auth.mobile_refresh',
  method: 'POST',
  path: '/v1/auth/mobile/refresh',
  body: strict({ refreshToken: z.string().min(32).max(256) }),
  response: ExtensionTokenPair,
  auth: { kind: 'public' },
  rateLimit: 'auth',
});

const MOBILE = ['mobile'] as CandidateAudience[];

/**
 * Mobile step-up, step 1 (T-901 section 2.1): the app asks for a single-use ticket bound to its
 * pairing and a fresh PKCE challenge, and opens the returned web URL in the system browser.
 */
export const authMobileStepUpStart = defineContract({
  id: 'auth.mobile_step_up_start',
  method: 'POST',
  path: '/v1/auth/mobile/step-up/start',
  body: strict({ codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  response: z.object({ url: z.url(), expiresIn: z.number().int() }),
  auth: { kind: 'authenticated', audiences: MOBILE },
  externalIo: true,
  rateLimit: 'auth',
});

/**
 * Step 2 (web, a step-up route): after the browser stepped up, the web page trades the ticket for
 * a one-time code bound to the ticket's pairing and challenge. Only the ticket's own user may.
 */
export const authMobileStepUpComplete = defineContract({
  id: 'auth.mobile_step_up_complete',
  method: 'POST',
  path: '/v1/auth/mobile/step-up/complete',
  body: strict({
    ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    redirectUri: z.url({ protocol: /^https$/ }).max(200),
  }),
  response: z.object({ code: z.string(), expiresIn: z.number().int() }),
  auth: { kind: 'authenticated', audiences: WEB },
  externalIo: true,
  stepUp: true,
  rateLimit: 'auth',
});

/** Step 3 (app): the code and its PKCE verifier, for a grant bound to this pairing (X-AP-Step-Up). */
export const authMobileStepUp = defineContract({
  id: 'auth.mobile_step_up',
  method: 'POST',
  path: '/v1/auth/mobile/step-up',
  body: strict({
    code: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    codeVerifier: z.string().min(43).max(128),
  }),
  response: z.object({ grant: z.string(), expiresIn: z.number().int() }),
  auth: { kind: 'authenticated', audiences: MOBILE },
  externalIo: true,
  rateLimit: 'auth',
});

export const authDevicesList = defineContract({
  id: 'auth.devices_list',
  method: 'GET',
  path: '/v1/auth/devices',
  response: z.object({ items: z.array(DeviceSummary) }),
  auth: withMobile({ kind: 'authenticated', audiences: WEB }),
  externalIo: true,
});

export const authDevicesRevoke = defineContract({
  id: 'auth.devices_revoke',
  method: 'DELETE',
  path: '/v1/auth/devices/:pairingId',
  params: strict({ pairingId: Id }),
  response: ok,
  // T-901 part 3: a phone may revoke itself; revoking another device needs its step-up grant.
  auth: { kind: 'owner', audiences: ['web', 'mobile'], resource: 'device', idParam: 'pairingId' },
  externalIo: true,
  rateLimit: 'auth',
});
