/**
 * The paired browser sends an application by itself (T-957, docs/design/T-957.md sections 3 to 5).
 * Four steps, all for the extension audience only:
 *
 * 1. `next`: the oldest application that waits for this browser, with its plan and files, or why
 *    there is none.
 * 2. `permit`: the page as it stands after the fill. The server runs every send rule and answers a
 *    permit that is good once, for this page, for 60 seconds.
 * 3. `redeem`: the last call before the click. Every rule runs again; only `go: true` allows it.
 * 4. `result`: what the page showed. Accepted once.
 *
 * The attempt token travels in the body, beside the access token in the header: both are needed,
 * and both must name the same browser. No body holds a field value.
 */
import { z } from 'zod';
import { strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';
import { AutoBundle } from './auto-attempt';
import { PageUrl } from './extension';

const EXTENSION_ONLY: AuthPolicy = { kind: 'authenticated', audiences: ['extension'] };

const AttemptTokenValue = z.string().min(100).max(200);
const PermitValue = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** Why nothing is handed out. The extension asks again at its next minute. */
export const EXTENSION_SEND_IDLE = [
  'nothing_waiting',
  /** Another browser of this person holds an attempt. */
  'busy',
  /** The global stop for automatic sending. */
  'stopped',
] as const;

export const extensionSendNext = defineContract({
  id: 'extension_send.next',
  method: 'POST',
  path: '/v1/extension/send/next',
  response: z.union([
    // The runner's early invisible-check answer (T-1022) is not part of the browser's attempt:
    // there the person's own browser reports the page, and `extension_send.permit` decides.
    z.object({
      attempt: AutoBundle.omit({ passiveChecks: true }).extend({ token: AttemptTokenValue }),
    }),
    z.object({ idle: z.enum(EXTENSION_SEND_IDLE) }),
  ]),
  auth: EXTENSION_ONLY,
  rateLimit: 'extension_send',
  externalIo: true,
});

/** What is wrong on the page, by kind. Never a label, a message or a value. */
const EXTENSION_ISSUE_KINDS = [
  'invalid_field',
  'required_empty',
  'page_error',
  'no_submit_button',
] as const;

export const ExtensionPageFacts = strict({
  url: PageUrl,
  /** The strictest bot check on the page (T-954). */
  checkClass: z.enum(['none', 'passive', 'interactive']),
  /** The page is signed in to an account of the hiring system. */
  signedIn: z.boolean(),
  issueKinds: z.array(z.enum(EXTENSION_ISSUE_KINDS)).max(4),
});
export type ExtensionPageFacts = z.infer<typeof ExtensionPageFacts>;

/** Why the server said no. Also the reason in the audit row, with the permit's own reasons. */
const EXTENSION_SEND_REFUSALS = [
  'not_ready',
  'kill_switch',
  'route_closed',
  'page_changed',
  'interactive_check',
  'passive_check_closed',
  'account_signed_in',
  'page_not_ready',
  'approval_not_covered',
  'lane_not_auto',
  /** SubmitGate itself said no: outside production, or a target it does not allow. */
  'target_refused',
] as const;
export type ExtensionSendRefusal = (typeof EXTENSION_SEND_REFUSALS)[number];
const Refused = z.object({ refused: z.enum(EXTENSION_SEND_REFUSALS) });

export const extensionSendPermit = defineContract({
  id: 'extension_send.permit',
  method: 'POST',
  path: '/v1/extension/send/permit',
  body: strict({ token: AttemptTokenValue, page: ExtensionPageFacts }),
  response: z.union([
    z.object({
      permit: PermitValue,
      expiresAt: z.iso.datetime(),
      /** The extension refuses a permit from another environment than its own build. */
      env: z.string().max(20),
    }),
    Refused,
  ]),
  auth: EXTENSION_ONLY,
  rateLimit: 'extension_send',
  bodyLimitBytes: 8 * 1024,
  externalIo: true,
});

export const extensionSendRedeem = defineContract({
  id: 'extension_send.redeem',
  method: 'POST',
  path: '/v1/extension/send/redeem',
  body: strict({ token: AttemptTokenValue, permit: PermitValue, page: ExtensionPageFacts }),
  response: z.union([z.object({ go: z.literal(true) }), Refused]),
  auth: EXTENSION_ONLY,
  rateLimit: 'extension_send',
  bodyLimitBytes: 8 * 1024,
  externalIo: true,
});

/**
 * `submitted`: the hiring system's own confirmation was seen. `not_clicked`: the page changed in the
 * last moment and nothing was pressed. `site_rejected`: the page showed errors. `unclear`: neither a
 * confirmation nor an error. Everything but `submitted` goes to the person, and nothing is retried.
 */
const EXTENSION_SEND_OUTCOMES = [
  'submitted',
  'challenge',
  'not_clicked',
  'site_rejected',
  'unclear',
] as const;
export type ExtensionSendOutcome = (typeof EXTENSION_SEND_OUTCOMES)[number];

export const extensionSendResult = defineContract({
  id: 'extension_send.result',
  method: 'POST',
  path: '/v1/extension/send/result',
  body: strict({ token: AttemptTokenValue, outcome: z.enum(EXTENSION_SEND_OUTCOMES) }),
  response: z.object({ ok: z.literal(true) }),
  auth: EXTENSION_ONLY,
  rateLimit: 'extension_send',
  bodyLimitBytes: 4 * 1024,
  externalIo: true,
});

/** The four routes under one name, so the route table stays under its line limit. */
export const extensionSendRoutes = {
  'extension_send.next': extensionSendNext,
  'extension_send.permit': extensionSendPermit,
  'extension_send.redeem': extensionSendRedeem,
  'extension_send.result': extensionSendResult,
} as const;
