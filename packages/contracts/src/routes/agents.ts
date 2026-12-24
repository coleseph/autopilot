import { z } from 'zod';
import { Id, Page, PageQuery, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Agent actions (T-604 part 9c, T-607, docs/design/T-604.md section 9). Agents only draft: every
 * action waits for the user's own approval, and "execute" hands the approved draft back as a
 * `mailto:` link or text to copy. Nothing here sends anything, and there is no bulk approve.
 */
const owner: AuthPolicy = {
  kind: 'owner',
  audiences: ['web'],
  resource: 'agent_action',
  idParam: 'actionId',
};

export const AgentActionStatus = z.enum([
  'pending_approval',
  'approved',
  'rejected',
  'executed',
  'expired',
]);

export const AgentActionView = z.object({
  id: Id,
  agentType: z.enum(['follow_up', 'outreach', 'content', 'portfolio']),
  kind: z.string(),
  status: AgentActionStatus,
  createdAt: z.iso.datetime(),
  /** Pending actions expire if not approved by then. Null once decided. */
  expiresAt: z.iso.datetime().nullable(),
  channel: z.enum(['mailto', 'copy', 'gmail_send', 'linkedin_share']).nullable(),
  recipientName: z.string().nullable(),
  /** `j•••@acme.com`. The full address only ever appears inside the execute handoff (AB-14). */
  recipientEmailMasked: z.string().nullable(),
  subject: z.string().nullable(),
  body: z.string().nullable(),
});
export type AgentActionView = z.infer<typeof AgentActionView>;

/** Why an approval or execution was refused. Shown to the user as a closed set of messages. */
export const AgentDenial = z.enum([
  'kill_switch',
  'suppressed',
  'not_pending',
  'run_not_active',
  'expired',
  'step_up_required',
  'weekly_cap',
  'recipient_cooldown',
  'not_approved',
  'channel_not_enabled',
]);
export type AgentDenial = z.infer<typeof AgentDenial>;

export const agentsActionsList = defineContract({
  id: 'agents.listActions',
  method: 'GET',
  path: '/v1/agents/actions',
  query: PageQuery,
  response: Page(AgentActionView),
  auth: withMobile({ kind: 'authenticated', audiences: ['web'] }),
});

const Params = strict({ actionId: Id });

/** The first approval in a session needs a fresh step-up (T-607); a denial carries its reason in `details[0].code`. */
export const agentsActionApprove = defineContract({
  id: 'agents.approveAction',
  method: 'POST',
  path: '/v1/agents/actions/:actionId/approve',
  params: Params,
  response: z.object({ id: Id, status: z.literal('approved') }),
  auth: withMobile(owner),
  externalIo: true,
});

export const agentsActionReject = defineContract({
  id: 'agents.rejectAction',
  method: 'POST',
  path: '/v1/agents/actions/:actionId/reject',
  params: Params,
  response: z.object({ id: Id, status: z.literal('rejected') }),
  auth: withMobile(owner),
  externalIo: true,
});

export const agentsActionExecute = defineContract({
  id: 'agents.executeAction',
  method: 'POST',
  path: '/v1/agents/actions/:actionId/execute',
  params: Params,
  response: z.object({
    id: Id,
    handoff: z.discriminatedUnion('channel', [
      z.object({ channel: z.literal('mailto'), url: z.string().startsWith('mailto:') }),
      z.object({ channel: z.literal('copy'), text: z.string() }),
    ]),
  }),
  auth: withMobile(owner),
  externalIo: true,
});
