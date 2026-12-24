import { z } from 'zod';
import { Id, Page, PageQuery, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/**
 * Outreach contacts (T-604). Discovered addresses are shown masked; an address the user typed is
 * shown back. The public opt-out lets a recipient stop all outreach to their address, for every
 * user, and answers identically whether or not the address is known.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const RoleBucket = z.enum(['hiring_manager', 'recruiter', 'team_member', 'role_address']);

export const ContactView = z.object({
  id: Id,
  name: z.string(),
  roleTitle: z.string().nullable(),
  roleBucket: RoleBucket.nullable(),
  source: z.enum(['user', 'company_page']),
  sourceUrl: z.string().nullable(),
  jobId: Id.nullable(),
  /** Typed by the user: shown back. Discovered: masked. Null when there is no address. */
  email: z.string().nullable(),
  hasEmail: z.boolean(),
  suppressed: z.boolean(),
});
export type ContactView = z.infer<typeof ContactView>;

export const contactsList = defineContract({
  id: 'contacts.list',
  method: 'GET',
  path: '/v1/contacts',
  query: PageQuery,
  response: Page(ContactView),
  auth: withMobile(AUTH_WEB),
});

export const contactsAdd = defineContract({
  id: 'contacts.add',
  method: 'POST',
  path: '/v1/contacts',
  body: strict({
    name: z.string().trim().min(1).max(200),
    roleTitle: z.string().trim().min(1).max(200).optional(),
    roleBucket: RoleBucket.optional(),
    email: z.email().max(254),
    jobId: Id.optional(),
  }),
  response: z.object({ result: z.enum(['added', 'duplicate', 'cap', 'suppressed']) }),
  auth: withMobile(AUTH_WEB),
});

/** "They asked not to be contacted": suppresses the address for everyone; only the user's own contacts. */
export const contactsMarkSuppressed = defineContract({
  id: 'contacts.markSuppressed',
  method: 'POST',
  path: '/v1/contacts/suppress',
  body: strict({ contactId: Id }),
  response: z.object({ ok: z.literal(true) }),
  auth: withMobile(AUTH_WEB),
});

export const optOut = defineContract({
  id: 'outreach.optOut',
  method: 'POST',
  path: '/v1/optout',
  body: strict({ email: z.email().max(254) }),
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'public' },
  rateLimit: 'optout',
});

/**
 * "Find people" (T-604 part 9b): the user starts an outreach run. Runs start only from this
 * request (TM-INB-04). The run drafts notes for the user's approval; it never sends. At most one
 * per UTC day (429 `rate_limited`), none while a run is still going (409 `conflict`).
 */
export const outreachRunsStart = defineContract({
  id: 'outreach.startRun',
  method: 'POST',
  path: '/v1/outreach/runs',
  response: z.object({ result: z.literal('queued') }),
  auth: AUTH_WEB,
});
