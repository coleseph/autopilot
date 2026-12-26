/**
 * Support console data access (T-512, docs/design/T-512.md). This is the only part of @autopilot/db
 * that apps/admin may import. Every call goes through a `support_*` SECURITY DEFINER function: the
 * connection's role (autopilot_support) has no table privilege, and each function checks the user's
 * grant and writes the audit row in the same transaction.
 */
import { sql } from 'drizzle-orm';
import type { StaffRole, SupportScope } from '@autopilot/contracts';
import { createDatabase, createPool, type Database } from './client.js';
import type { PoolAuth } from './pool-auth.js';
import { termsStaffTx, type TermsStaffTx } from './support-terms.js';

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

/** The closed list of reasons a posting's automatic scam flag may be cleared for (support_clear_posting_flag). */
export const POSTING_CLEAR_REASONS = [
  'not_scam',
  'legitimate_employer',
  'false_signal',
  'duplicate_review',
] as const;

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
  /**
   * Same audited revoke, and also returns the identity provider's user id so the caller can end the provider
   * sessions. providerUserId is null for an unknown user (the audit row is still written).
   */
  revokeSessionsWithTarget(
    userId: string,
    reason: RevokeReason,
  ): Promise<{ revoked: number; providerUserId: string | null }>;
  /**
   * T-508 support path: with the user's active grant for the account scope, clears the cards of
   * their duplicate-card-blocked subscriptions for this account and unblocks them. Audited as
   * support.billing.allow_card. Returns how many subscriptions were unblocked. Throws 42501
   * without a grant, 23514 without a ticket reference.
   */
  allowBillingCard(userId: string, grantId: string, ticketRef: string): Promise<number>;
  /**
   * CO-27: with the user's active account grant and a ticket reference, clears their shared-mailbox
   * flag. Audited as support.flag_clear; at most 20 clears an hour per staff member. Returns false
   * when no flag was in force. Throws 42501 without a grant or over the limit, 23514 without a
   * ticket reference.
   */
  clearAccountFlag(userId: string, grantId: string, ticketRef: string): Promise<boolean>;
  /**
   * CO-16: clears the automatic scam flag on a posting. Needs an active staff member (support or
   * admin), a ticket reference and a reason from POSTING_CLEAR_REASONS; audited as
   * support.posting_flag_clear (no subject user); at most 20 clears an hour per staff member. Returns
   * false when no flag was standing. Throws 42501 for an unknown staff member or over the limit, 23514
   * for a bad ticket or reason.
   */
  clearPostingFlag(jobId: string, ticketRef: string, reason: string): Promise<boolean>;
  /**
   * T-711, admin role only: the newest dead outbox rows (ids, topic, attempts, error code; never the
   * payload or the user). Throws 42501 for anyone but an active admin.
   */
  listDeadOutbox(limit: number): Promise<DeadOutboxEntry[]>;
  /**
   * T-711, admin role only: puts a dead row back in the queue with a fresh attempt budget, audited
   * as support.outbox.requeue in the owning user's log, and wakes the workers. Returns false when no
   * dead row has that id. Throws 42501 for anyone but an active admin, 23514 without a ticket.
   */
  requeueOutbox(id: string, ticketRef: string): Promise<boolean>;
  /**
   * T-950 part 4, admin role only: the crawl boards that are paused now (a bot check or a robots
   * refusal), latest-ending pause first. Boards hold no user data. Throws 42501 for anyone but an
   * active admin.
   */
  listPausedCrawlBoards(limit: number): Promise<PausedCrawlBoard[]>;
  /**
   * T-950 part 4, admin role only: lifts a board's pause early. Records a resume event on the board,
   * drops the host's robots or bot-check hold, and audits `crawl.pause_cleared` (actor support:<staff>,
   * no user, the ticket as reason); at most 20 clears an hour per staff member. Returns false when the
   * board is not paused. Throws 42501 for anyone but an active admin or over the limit, 23514 without
   * a ticket reference.
   */
  clearCrawlPause(boardId: string, ticketRef: string): Promise<boolean>;
}

export interface PausedCrawlBoard {
  readonly boardId: string;
  readonly ats: string;
  readonly slug: string;
  readonly hostKey: string | null;
  readonly reason: string;
  readonly pausedUntil: Date;
  /** Pauses in a row; each doubles the wait up to 30 days. */
  readonly pauseCount: number;
}

export interface DeadOutboxEntry {
  readonly id: string;
  readonly topic: string;
  readonly attempts: number;
  readonly lastErrorCode: string | null;
  readonly deadSince: Date;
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
    async revokeSessionsWithTarget(userId, reason) {
      const res = await tx.execute<{ revoked: number; provider_user_id: string | null }>(
        sql`select * from support_revoke_sessions_target(${userId}::uuid, ${reason})`,
      );
      const row = res.rows[0];
      return { revoked: row?.revoked ?? 0, providerUserId: row?.provider_user_id ?? null };
    },
    async allowBillingCard(userId, grantId, ticketRef) {
      const res = await tx.execute<{ n: number }>(
        sql`select support_billing_allow_card(${userId}::uuid, ${grantId}::uuid, ${ticketRef}) as n`,
      );
      return res.rows[0]?.n ?? 0;
    },
    async clearPostingFlag(jobId, ticketRef, reason) {
      const res = await tx.execute<{ cleared: boolean }>(
        sql`select support_clear_posting_flag(${jobId}::uuid, ${ticketRef}, ${reason}) as cleared`,
      );
      return res.rows[0]?.cleared === true;
    },
    async clearAccountFlag(userId, grantId, ticketRef) {
      const res = await tx.execute<{ cleared: boolean }>(
        sql`select support_clear_account_flag(${userId}::uuid, ${grantId}::uuid, ${ticketRef}) as cleared`,
      );
      return res.rows[0]?.cleared === true;
    },
    async listDeadOutbox(limit) {
      const res = await tx.execute<{
        id: string;
        topic: string;
        attempts: number;
        last_error_code: string | null;
        dead_since: Date | string;
      }>(sql`select * from support_outbox_dead(${limit}::integer)`);
      return res.rows.map((r) => ({
        id: r.id,
        topic: r.topic,
        attempts: r.attempts,
        lastErrorCode: r.last_error_code,
        deadSince: new Date(r.dead_since),
      }));
    },
    async listPausedCrawlBoards(limit) {
      const res = await tx.execute<{
        board_id: string;
        ats: string;
        slug: string;
        host_key: string | null;
        paused_reason: string;
        paused_until: Date | string;
        pause_count: number;
      }>(sql`select * from support_crawl_paused(${limit}::integer)`);
      return res.rows.map((r) => ({
        boardId: r.board_id,
        ats: r.ats,
        slug: r.slug,
        hostKey: r.host_key,
        reason: r.paused_reason,
        pausedUntil: new Date(r.paused_until),
        pauseCount: r.pause_count,
      }));
    },
    async clearCrawlPause(boardId, ticketRef) {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select support_crawl_pause_clear(${boardId}::uuid, ${ticketRef}) as ok`,
      );
      return res.rows[0]?.ok === true;
    },
    async requeueOutbox(id, ticketRef) {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select support_outbox_requeue(${id}::uuid, ${ticketRef}) as ok`,
      );
      return res.rows[0]?.ok === true;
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

export interface StaffIdentity {
  readonly staffId: string;
  readonly role: StaffRole;
  readonly email: string;
  /** Active hardware keys; zero means the member must enrol before signing in. */
  readonly keyCount: number;
  /** Raised to end every session of this member; a session cookie holds the value it was issued at. */
  readonly sessionEpoch: number;
}

export interface StaffKeyRecord {
  readonly credentialId: string;
  readonly publicKey: string;
  readonly aaguid: string;
  readonly signCount: number;
  readonly transports: readonly string[];
}

export interface StaffListEntry {
  readonly id: string;
  readonly email: string;
  readonly role: StaffRole;
  readonly disabledAt: Date | null;
  readonly keyCount: number;
}

/** Staff identity, key and audit functions (design section 5). The acting staff id is passed explicitly where a function checks it. */
export interface StaffTx extends TermsStaffTx {
  /** The active staff member for a verified SSO subject, or null. */
  lookup(authSubject: string): Promise<StaffIdentity | null>;
  keys(staffId: string): Promise<StaffKeyRecord[]>;
  /** Consumes a one-time enrolment code and stores the key. Throws 42501 for a bad, used, expired or other member's code. */
  registerKey(input: {
    staffId: string;
    codeHash: string;
    credentialId: string;
    publicKey: string;
    aaguid: string;
    transports: readonly string[];
  }): Promise<void>;
  /** Stores the new signature counter. False means it did not advance and the key was retired as possibly cloned. */
  advanceCounter(credentialId: string, newCount: number): Promise<boolean>;
  record(
    staffId: string | null,
    action: 'staff.sign_in' | 'staff.sign_in_failed' | 'staff.session.revoke_all',
    detail: string,
  ): Promise<void>;
  /** Break-glass audit row (request, approve, issue). Approval needs an admin; all need a registered key. */
  recordBreakglass(
    actorId: string,
    action: 'breakglass.request' | 'breakglass.approve' | 'breakglass.issue',
    detail: string,
  ): Promise<void>;
  /** Ends every session of `targetId`: yourself, or anyone when the actor is an admin with a key. Returns the new epoch. */
  signOutAll(actorId: string, targetId: string): Promise<number>;
  /** Admin only. */
  createStaff(
    actorId: string,
    input: { authSubject: string; email: string; role: StaffRole },
  ): Promise<string>;
  disableStaff(actorId: string, targetId: string): Promise<void>;
  listStaff(actorId: string): Promise<StaffListEntry[]>;
  issueEnrolment(
    actorId: string,
    targetId: string,
    codeHash: string,
    ttlMinutes: number,
  ): Promise<Date>;
}

function wrapStaff(tx: SupportDbTx): StaffTx {
  return {
    ...termsStaffTx(tx),
    async lookup(authSubject) {
      const res = await tx.execute<{
        staff_id: string;
        role: StaffRole;
        email: string;
        key_count: number;
        session_epoch: number;
      }>(sql`select * from staff_lookup(${authSubject})`);
      const r = res.rows[0];
      return r
        ? {
            staffId: r.staff_id,
            role: r.role,
            email: r.email,
            keyCount: r.key_count,
            sessionEpoch: r.session_epoch,
          }
        : null;
    },
    async keys(staffId) {
      const res = await tx.execute<{
        credential_id: string;
        public_key: string;
        aaguid: string;
        sign_count: string | number;
        transports: string[] | null;
      }>(sql`select * from staff_keys(${staffId}::uuid)`);
      return res.rows.map((r) => ({
        credentialId: r.credential_id,
        publicKey: r.public_key,
        aaguid: r.aaguid,
        signCount: Number(r.sign_count),
        transports: r.transports ?? [],
      }));
    },
    async registerKey(i) {
      await tx.execute(sql`select staff_key_register(${i.staffId}::uuid, ${i.codeHash}, ${i.credentialId},
        ${i.publicKey}, ${i.aaguid}, ${`{${i.transports.map((t) => `"${t.replaceAll('"', '')}"`).join(',')}}`}::text[])`);
    },
    async advanceCounter(credentialId, newCount) {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select staff_key_counter(${credentialId}, ${newCount}::bigint) as ok`,
      );
      return res.rows[0]?.ok === true;
    },
    async record(staffId, action, detail) {
      await tx.execute(sql`select staff_record(${staffId}::uuid, ${action}, ${detail})`);
    },
    async recordBreakglass(actorId, action, detail) {
      await tx.execute(sql`select staff_breakglass_record(${actorId}::uuid, ${action}, ${detail})`);
    },
    async signOutAll(actorId, targetId) {
      const res = await tx.execute<{ epoch: number }>(
        sql`select staff_sign_out_all(${actorId}::uuid, ${targetId}::uuid) as epoch`,
      );
      return res.rows[0]?.epoch ?? 0;
    },
    async createStaff(actorId, i) {
      const res = await tx.execute<{ id: string }>(
        sql`select staff_create(${actorId}::uuid, ${i.authSubject}, ${i.email}, ${i.role}) as id`,
      );
      return res.rows[0]?.id ?? '';
    },
    async disableStaff(actorId, targetId) {
      await tx.execute(sql`select staff_disable(${actorId}::uuid, ${targetId}::uuid)`);
    },
    async listStaff(actorId) {
      const res = await tx.execute<{
        id: string;
        email: string;
        role: StaffRole;
        disabled_at: Date | null;
        key_count: number;
      }>(sql`select * from staff_list(${actorId}::uuid)`);
      return res.rows.map((r) => ({
        id: r.id,
        email: r.email,
        role: r.role,
        disabledAt: r.disabled_at === null ? null : new Date(r.disabled_at),
        keyCount: r.key_count,
      }));
    },
    async issueEnrolment(actorId, targetId, codeHash, ttlMinutes) {
      const res = await tx.execute<{ expires: Date }>(
        sql`select staff_enrol_issue(${actorId}::uuid, ${targetId}::uuid, ${codeHash}, ${ttlMinutes}::integer) as expires`,
      );
      return new Date(res.rows[0]?.expires ?? 0);
    },
  };
}

/**
 * Runs fn in one transaction as autopilot_support for the staff sign-in path, where no staff member is
 * authenticated yet. The role can only execute `staff_*` functions here; none returns user data.
 */
export async function withStaffTx<T>(
  db: Database,
  ctx: { readonly traceId: string },
  fn: (tx: StaffTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role autopilot_support`);
    await tx.execute(sql`select set_config('app.trace_id', ${ctx.traceId}, true)`);
    return fn(wrapStaff(tx));
  });
}

export interface SupportConnection {
  readonly db: Database;
  close(): Promise<void>;
}

/**
 * Opens the admin app's own pool. The login must be the only member of autopilot_support (see
 * docs/runbooks/infra.md); every transaction then runs `set local role autopilot_support`.
 */
export function connectSupport(
  connectionString: string,
  max = 5,
  auth?: PoolAuth,
): SupportConnection {
  const pool = createPool({ connectionString, max, applicationName: 'autopilot-admin', auth });
  return { db: createDatabase(pool), close: () => pool.end() };
}

export { poolAuthFromEnv } from './pool-auth.js';
export type { TermsConfirmInput, TermsConfirmationRow, TermsTaskRow } from './support-terms.js';
export type { Database as SupportDatabase };
