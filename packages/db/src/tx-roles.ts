/** Which roles a system transaction may run as, and the scopes each of them may use. */
import type { SystemScope } from './scopes.js';

/**
 * The roles a system transaction may run as, a closed list. Workers run as `autopilot_worker`. The
 * API login is not a member of it (`app.system_scope` is caller-settable, so membership would
 * hand the API every worker scope); it holds `autopilot_api_system` instead (migration 0084), a
 * role whose policies name only API_SYSTEM_SCOPES.
 */
export const SYSTEM_TX_ROLES = [
  'autopilot_worker',
  'autopilot_api_system',
  'autopilot_gmail',
  'autopilot_mail',
] as const;
export type SystemTxRole = (typeof SYSTEM_TX_ROLES)[number];

/**
 * The scopes the API process uses, a closed tuple. `withSystemTx` refuses any other scope for
 * `autopilot_api_system` before touching the database, and every policy `TO autopilot_api_system`
 * must name only these (catalog test). Adding a scope is a reviewed edit here and in a migration.
 */
export const API_SYSTEM_SCOPES = [
  'account_deletion',
  'audit_auth_anon',
  'auth_identity',
  'billing_customer_lookup',
  'billing_sync',
  'contact_optout',
  'gmail_mailbox_lookup',
  'gmail_sync',
  'llm_guest',
  'notification_unsubscribe',
] as const satisfies readonly SystemScope[];

/** Per-role scope allow-lists; a role not listed may use every scope. */
export const SYSTEM_ROLE_SCOPES: Readonly<Record<SystemTxRole, readonly SystemScope[] | null>> = {
  autopilot_worker: null,
  autopilot_api_system: API_SYSTEM_SCOPES,
  // The Gmail fleet's role (CO-28): a scope it has no policy for finds no rows, so no allow-list here;
  // gmail-group.int.test.ts proves exactly which scopes its policies name.
  autopilot_gmail: null,
  autopilot_mail: ['job_mail', 'job_mail_lookup'],
};
