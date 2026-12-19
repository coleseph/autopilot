/**
 * Support console data access (T-512, docs/design/T-512.md). This is the only part of @autopilot/db
 * that apps/admin may import. Every call goes through a `support_*` SECURITY DEFINER function: the
 * connection's role (autopilot_support) has no table privilege, and each function checks the user's
 * grant and writes the audit row in the same transaction.
 */
import { sql } from 'drizzle-orm';
import type { SupportScope } from '@autopilot/contracts';
import type { Database } from './client.js';

/** Source columns each scope function reads (table.column). A test checks none is S3 or flagged N, E, K or H. */
export const SUPPORT_SOURCE_COLUMNS: Record<SupportScope, readonly string[]> = {
  account: [
    'users.created_at',
    'users.status',
    'subscriptions.plan',
    'subscriptions.status',
    'subscriptions.current_period_end',
    'export_jobs.status',
    'deletion_requests.status',
    'extension_pairings.pairing_id',
  ],
  applications_summary: [
    'applications.id',
    'applications.ats',
    'applications.state',
    'applications.lane',
    'applications.state_changed_at',
    'applications.submitted_at',
    'applications.created_at',
    'jobs.title',
    'companies.name',
  ],
  inbox_summary: [
    'email_events.id',
    'email_events.category',
    'email_events.method',
    'email_events.action_taken',
    'email_events.received_at',
    'email_events.dry_run',
    'email_events.linked_application_id',
  ],
  agent_activity: [
    'agent_actions.id',
    'agent_actions.kind',
    'agent_actions.status',
    'agent_actions.created_at',
    'agent_actions.approved_at',
    'agent_actions.executed_at',
    'agent_runs.agent_type',
  ],
  profile_structure: [
    'profiles.id',
    'profiles.name',
    'profiles.is_default',
    'profiles.autonomy',
    'profiles.archived_at',
    'profile_titles.profile_id',
    'profile_answer_overrides.profile_id',
    'profile_resume_variants.profile_id',
    'experience_facts.id',
  ],
};

/** Name of the database function behind each scope. */
export const SUPPORT_SCOPE_FUNCTIONS: Record<SupportScope, string> = {
  account: 'support_read_account',
  applications_summary: 'support_read_applications_summary',
  inbox_summary: 'support_read_inbox_summary',
  agent_activity: 'support_read_agent_activity',
  profile_structure: 'support_read_profile_structure',
};

export type RevokeReason = 'user_request' | 'suspected_compromise' | 'abuse';

export interface SupportGrantRef {
  readonly grantId: string;
  readonly userId: string;
  readonly scopes: readonly SupportScope[];
  readonly expiresAt: Date;
  readonly ticketRef: string | null;
}

type Row = Record<string, unknown>;

type SupportDbTx = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface SupportTx {
  /** Rows of a scope view for one user. Throws SQLSTATE 42501 without an active grant for that scope. */
  read(scope: SupportScope, userId: string, grantId: string): Promise<Row[]>;
  listGrants(): Promise<SupportGrantRef[]>;
  /** Audits and revokes the user's extension tokens; returns how many rows were revoked. WorkOS sessions are revoked by the caller. */
  revokeSessions(userId: string, reason: RevokeReason): Promise<number>;
}

function wrap(tx: SupportDbTx): SupportTx {
  return {
    async read(scope, userId, grantId) {
      const fn = sql.identifier(SUPPORT_SCOPE_FUNCTIONS[scope]);
      const res = await tx.execute<Row>(
        sql`select * from ${fn}(${userId}::uuid, ${grantId}::uuid)`,
      );
      return res.rows;
    },
    async listGrants() {
      const res = await tx.execute<{
        grant_id: string;
        user_id: string;
        scopes: SupportScope[];
        expires_at: Date;
        ticket_ref: string | null;
      }>(sql`select * from support_list_grants()`);
      return res.rows.map((r) => ({
        grantId: r.grant_id,
        userId: r.user_id,
        scopes: r.scopes,
        expiresAt: new Date(r.expires_at),
        ticketRef: r.ticket_ref,
      }));
    },
    async revokeSessions(userId, reason) {
      const res = await tx.execute<{ n: number }>(
        sql`select support_revoke_sessions(${userId}::uuid, ${reason}) as n`,
      );
      return res.rows[0]?.n ?? 0;
    },
  };
}

/**
 * Runs fn in one transaction as the given staff member. The staff id and trace id are
 * transaction-local settings that the database functions read; the staff id must come from the
 * admin app's verified session, never from a request body.
 */
export async function withSupportTx<T>(
  db: Database,
  staff: { readonly staffId: string; readonly traceId: string },
  fn: (tx: SupportTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    // The functions are executable by this role only; every call runs as it, whatever login role the pool uses.
    await tx.execute(sql`set local role autopilot_support`);
    await tx.execute(sql`select set_config('app.staff_id', ${staff.staffId}, true)`);
    await tx.execute(sql`select set_config('app.trace_id', ${staff.traceId}, true)`);
    return fn(wrap(tx));
  });
}
