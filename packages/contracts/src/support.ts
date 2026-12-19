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
