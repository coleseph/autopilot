import { z } from 'zod';
import { strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';
import {
  SendApprovalClient,
  SendApprovalRecord,
  SendApprovalText,
  SendScope,
} from '../send-approval';

/**
 * The send approval (T-955, docs/design/T-955.md section 5). The web audience reads and manages it.
 * The phone and the extension side panel show the status and the stop button, so they may read and
 * withdraw; nothing but the web ever grants, widens or narrows. The extension can never turn sending
 * on. The phone gets the full page later (docs/plan/mobile/tools/parity.py).
 */
const AUTH_MANAGE: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };
const AUTH_STATUS: AuthPolicy = { kind: 'authenticated', audiences: ['web', 'extension'] };

export const SendApprovalView = z.object({
  /** The current text version. */
  version: z.number().int().min(1),
  text: SendApprovalText,
  /** Null when the person never decided. */
  approval: SendApprovalRecord.nullable(),
  /** True when the person has not decided at the current version: the client asks once. */
  ask: z.boolean(),
});
export type SendApprovalView = z.infer<typeof SendApprovalView>;

export const sendApprovalGet = defineContract({
  id: 'sendApproval.get',
  method: 'GET',
  path: '/v1/send-approval',
  response: SendApprovalView,
  auth: withMobile(AUTH_STATUS),
});

/**
 * Turns sending on, or widens it: always a new approval, always step-up. A `version` that is not the
 * current one is 409 `stale_text`, so nobody can grant text they were not shown. On an active approval
 * at the current version a body that widens nothing is 409 `not_widening`: use `narrow`.
 */
export const sendApprovalGrant = defineContract({
  id: 'sendApproval.grant',
  method: 'PUT',
  path: '/v1/send-approval',
  body: strict({ version: z.number().int().min(1), scope: SendScope, client: SendApprovalClient }),
  response: SendApprovalView,
  auth: AUTH_MANAGE,
  stepUp: true,
});

/**
 * Narrows the active approval; the server compares each field with the stored scope and answers 409
 * `needs_step_up_route` for any widening, even beside a narrowing field. No step-up: stopping or
 * tightening is never harder than starting.
 */
export const sendApprovalNarrow = defineContract({
  id: 'sendApproval.narrow',
  method: 'PATCH',
  path: '/v1/send-approval',
  body: strict({ scope: SendScope, client: SendApprovalClient.optional() }),
  response: SendApprovalView,
  auth: AUTH_MANAGE,
});

export const SendApprovalWithdrawn = z.object({
  withdrawnAt: z.iso.datetime(),
  /** Applications already past their click when the withdrawal committed; they finish and count as sent (D10). */
  alreadySending: z.number().int().min(0),
});
export type SendApprovalWithdrawn = z.infer<typeof SendApprovalWithdrawn>;

/** One switch that stops everything (D7). No step-up. Withdrawing with nothing active is 404. */
export const sendApprovalWithdraw = defineContract({
  id: 'sendApproval.withdraw',
  method: 'DELETE',
  path: '/v1/send-approval',
  query: strict({ client: SendApprovalClient.optional() }),
  response: SendApprovalWithdrawn,
  auth: withMobile(AUTH_STATUS),
});
