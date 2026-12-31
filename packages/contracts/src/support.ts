import { z } from 'zod';
import { Id } from './common';

/**
 * Support access (T-512, docs/design/T-512.md). A scope is a closed list; each maps to exactly one
 * database function with a fixed column allowlist, so adding a scope is a reviewed change.
 */
export const SUPPORT_SCOPES = [
  'account',
  'applications_summary',
  'inbox_summary',
  'agent_activity',
  'profile_structure',
] as const;
export const SupportScope = z.enum(SUPPORT_SCOPES);
export type SupportScope = z.infer<typeof SupportScope>;

/** Allowed grant durations in hours. 72 h is the ceiling; there is no renewal. */
export const SUPPORT_DURATION_HOURS = { '1h': 1, '24h': 24, '72h': 72 } as const;
export const SupportDuration = z.enum(['1h', '24h', '72h']);
export type SupportDuration = z.infer<typeof SupportDuration>;

export const MAX_ACTIVE_SUPPORT_GRANTS = 3;

export const SupportGrant = z.object({
  id: Id,
  scopes: z.array(SupportScope).min(1).max(SUPPORT_SCOPES.length),
  ticketRef: z.string().nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
});
export type SupportGrant = z.infer<typeof SupportGrant>;

/** One entry of the user's own "Support access" history. The staff member shows as a short id, never an email. */
export const SupportActivityItem = z.object({
  id: Id,
  action: z.string(),
  agent: z.string().nullable(),
  scope: z.string().nullable(),
  grantId: Id.nullable(),
  at: z.iso.datetime(),
});
export type SupportActivityItem = z.infer<typeof SupportActivityItem>;

/**
 * Staff audit actions (docs/design/T-512.md section 5). These go to `staff_audit_events`, not to a
 * user's audit log. The database CHECK is generated from this list and a test compares them.
 */
export const STAFF_AUDIT_ACTIONS = [
  'staff.sign_in',
  'staff.sign_in_failed',
  'staff.create',
  'staff.disable',
  'staff.enrol.issue',
  'staff.key.enroll',
  'staff.key.clone_suspected',
  'staff.session.revoke_all',
  'breakglass.request',
  'breakglass.approve',
  'breakglass.issue',
  // T-953: what each application site's terms allow. Granting the right, confirming an entry, withdrawing.
  'terms.confirm',
  'terms.withdraw',
  'terms.grant',
  'terms.close',
  // T-991: the invite page. A code and its hash are never in the detail.
  'invite.create',
  'invite.cancel',
  // T-968: a held employer job is let through the checks, or goes back to the employer.
  'employer_job.clear',
  'employer_job.send_back',
] as const;
export type StaffAuditAction = (typeof STAFF_AUDIT_ACTIONS)[number];

export const STAFF_ROLES = ['support', 'admin'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
