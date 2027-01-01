import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Gmail triage (T-504). Every handler talks to Google, a KV store or the worker queue, so the
 * routes are `externalIo` and open their own short transactions.
 */
const WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const GmailMode = z.enum(['dry_run', 'active']);

export const GmailStatus = z.object({
  /** False while Gmail is switched off (T-1018): no page offers the connection. */
  offered: z.boolean(),
  connected: z.boolean(),
  status: z.enum(['not_connected', 'active', 'revoked', 'disconnecting', 'error']),
  mode: GmailMode.nullable(),
  connectedAt: z.string().nullable(),
  lastSyncAt: z.string().nullable(),
});
export type GmailStatus = z.infer<typeof GmailStatus>;

/** One triaged message as the user sees it: no subject, body or sender address exists to show. */
export const GmailActivityItem = z.object({
  id: Id,
  senderDomain: z.string().nullable(),
  category: z.string().nullable(),
  confidence: z.number().nullable(),
  method: z.string().nullable(),
  actionTaken: z.string().nullable(),
  dryRun: z.boolean(),
  receivedAt: z.string().nullable(),
  createdAt: z.string(),
  undoneAt: z.string().nullable(),
  undoExpiresAt: z.string().nullable(),
});

export const gmailStatus = defineContract({
  id: 'inbox.gmail_status',
  method: 'GET',
  path: '/v1/inbox/gmail',
  response: GmailStatus,
  auth: withMobile(WEB),
  externalIo: true,
});

export const gmailConnectStart = defineContract({
  id: 'inbox.gmail_connect_start',
  method: 'POST',
  path: '/v1/inbox/gmail/connect',
  response: z.object({ url: z.url() }),
  // Web only until T-926 binds the app's flow (flow cookie, pairing and verifier).
  auth: WEB,
  rateLimit: 'auth',
  externalIo: true,
});

export const gmailConnectComplete = defineContract({
  id: 'inbox.gmail_connect_complete',
  method: 'POST',
  path: '/v1/inbox/gmail/callback',
  body: strict({
    code: z.string().min(1).max(2048),
    state: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .max(64),
  }),
  response: GmailStatus,
  // Web only until T-926 binds the app's flow (flow cookie, pairing and verifier).
  auth: WEB,
  rateLimit: 'auth',
  externalIo: true,
});

/**
 * The phone's connect flow (T-926, docs/design/T-926.md). Four routes bind the flow to the phone that
 * started it: the app starts it and gets a `/m/gmail-start` link, the web server trades the
 * single-use ticket in that link for Google's URL and a flow cookie (`flow`), the web callback hands
 * Google's code to `stash` together with that cookie, and the app finishes with its pairing and PKCE
 * verifier. A separate start route keeps the web contract as it was; a state is `m.<32>` here and
 * unprefixed on web, so each completion refuses the other's state by shape alone.
 */
const MobileState = z.string().regex(/^m\.[A-Za-z0-9_-]{32}$/);
const Challenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

export const GmailMobileResult = GmailStatus.extend({
  /** True when the user said no at Google: nothing was stored. */
  declined: z.boolean(),
});
export type GmailMobileResult = z.infer<typeof GmailMobileResult>;

export const gmailConnectStartMobile = defineContract({
  id: 'inbox.gmail_connect_start_mobile',
  method: 'POST',
  path: '/v1/inbox/gmail/connect/mobile',
  body: strict({ clientChallenge: Challenge }),
  /** `state` is the flow's handle for finish and cancel: the phone started it, so it may know it. */
  response: z.object({ url: z.url(), state: MobileState }),
  auth: { kind: 'authenticated', audiences: ['mobile'] },
  rateLimit: 'auth',
  externalIo: true,
});

/** Called by the web server, never by a browser: trades the 120-second ticket for Google's URL. */
export const gmailFlowBegin = defineContract({
  id: 'inbox.gmail_flow_begin',
  method: 'POST',
  path: '/v1/inbox/gmail/flow',
  body: strict({ ticket: z.string().regex(/^[A-Za-z0-9_-]{32}$/) }),
  response: z.object({ googleUrl: z.url(), flowCookie: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  auth: { kind: 'public' },
  rateLimit: 'auth',
  externalIo: true,
});

/** Called by the web callback with the code Google returned and the browser's flow cookie. */
export const gmailCallbackStash = defineContract({
  id: 'inbox.gmail_callback_stash',
  method: 'POST',
  path: '/v1/inbox/gmail/callback/stash',
  body: strict({
    state: MobileState,
    code: z.string().min(1).max(2048).optional(),
    declined: z.boolean().optional(),
    flowCookie: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  response: z.object({ returnNonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }),
  auth: { kind: 'public' },
  rateLimit: 'auth',
  externalIo: true,
});

export const gmailConnectCompleteMobile = defineContract({
  id: 'inbox.gmail_connect_complete_mobile',
  method: 'POST',
  path: '/v1/inbox/gmail/callback/mobile',
  body: strict({
    state: MobileState,
    clientVerifier: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
    /** The one-time value the return link carried: proves this phone's browser consented. */
    returnNonce: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  response: GmailMobileResult,
  auth: { kind: 'authenticated', audiences: ['mobile'] },
  rateLimit: 'auth',
  externalIo: true,
});

/** The browser session closed without an answer: drop the state now instead of waiting out its TTL. */
export const gmailConnectCancelMobile = defineContract({
  id: 'inbox.gmail_connect_cancel_mobile',
  method: 'POST',
  path: '/v1/inbox/gmail/connect/mobile/cancel',
  body: strict({ state: MobileState }),
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'authenticated', audiences: ['mobile'] },
  externalIo: true,
});

export const gmailModePut = defineContract({
  id: 'inbox.gmail_mode_put',
  method: 'PUT',
  path: '/v1/inbox/gmail/mode',
  body: strict({ mode: GmailMode }),
  response: GmailStatus,
  auth: withMobile(WEB),
  externalIo: true,
});

export const gmailActivity = defineContract({
  id: 'inbox.gmail_activity',
  method: 'GET',
  path: '/v1/inbox/gmail/activity',
  query: strict({ limit: z.coerce.number().int().min(1).max(200).optional() }),
  response: z.object({ items: z.array(GmailActivityItem) }),
  auth: withMobile(WEB),
  externalIo: true,
});

export const gmailUndo = defineContract({
  id: 'inbox.gmail_undo',
  method: 'POST',
  path: '/v1/inbox/gmail/activity/:eventId/undo',
  params: strict({ eventId: Id }),
  response: z.object({
    queued: z.literal(true),
    /** T-728: what happened to the application the email moved, if any. */
    application: z.enum(['reverted', 'kept', 'none']),
  }),
  auth: withMobile(WEB),
  externalIo: true,
});

export const gmailDisconnect = defineContract({
  id: 'inbox.gmail_disconnect',
  method: 'DELETE',
  path: '/v1/inbox/gmail',
  response: z.object({ disconnecting: z.literal(true) }),
  auth: withMobile(WEB),
  externalIo: true,
});

/**
 * Pub/Sub push (TM-INB-06). Public, but the handler verifies Google's OIDC token itself; the path
 * is in EXTERNAL_BEARER_PATHS so the session resolver ignores that bearer token.
 */
export const gmailPush = defineContract({
  id: 'inbox.gmail_push',
  method: 'POST',
  path: '/v1/webhooks/gmail',
  body: strict({
    message: z.looseObject({ data: z.string().max(4096), messageId: z.string().max(200) }),
    subscription: z.string().max(300),
    deliveryAttempt: z.number().int().optional(),
  }),
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'public' },
  rateLimit: 'none',
  bodyLimitBytes: 16 * 1024,
  externalIo: true,
});
