/**
 * System-actor scopes (T-102, TM-DB-04). The only ways a worker may run a
 * transaction that is not a user's own request. The list is closed: adding a
 * scope is a code change reviewed like any other, and cross-user scopes need a
 * matching policy in a migration.
 *
 * - `user`: the scope acts for exactly one user. The caller must name them;
 *   app.user_id is set and the ordinary RLS policies apply.
 * - `none`: the scope has no subject user. Only the policies created for that
 *   scope (migration 0003) grant any rows.
 */
export const SYSTEM_SCOPES = {
  /** Event life-cycle sweep (T-837): moves events through event_transition only. No user. */
  event_sweep: {
    subject: 'none',
    description: 'Move events through their life cycle: publish, go live, end, report',
  },
  /** Scheduled retention purge across users (T-210). Policies: <table>_retention_select/delete (migration 0011). */
  retention_purge: {
    subject: 'none',
    description: 'Delete rows that passed their register retention period',
  },
  /** Account deletion worker (T-210): deletes the users row, cascading. */
  account_deletion: {
    subject: 'user',
    description: 'Delete a user account and everything it owns',
  },
  /** Auto-lane runner and fill planning on behalf of a user (T-405, T-409). */
  application_runner: {
    subject: 'user',
    description: 'Prepare or submit an application for a user',
  },
  /** Gmail sync and triage for one connected mailbox (T-504). */
  gmail_sync: { subject: 'user', description: 'Sync and classify one user’s job-search mail' },
  /** Sorts a message that came to one person's address of ours (T-1014). */
  job_mail: { subject: 'user', description: 'Sort one message an employer sent to a user' },
  /**
   * Finds whose address a keyed hash belongs to (T-1014), through app_mail_recipient (SECURITY
   * DEFINER, gate app.mail_gate). Only the sorter's role may run it; no cross-user policy.
   */
  job_mail_lookup: {
    subject: 'none',
    description: 'Find which user an address for employers’ replies belongs to',
  },
  /** Matching and ranking for one user (T-309, T-311). */
  matching: { subject: 'user', description: 'Score and rank jobs for a user' },
  /**
   * Billing sync for one user (T-508): writes subscriptions, entitlements, billing_customers and
   * payment_fingerprints from state fetched from Stripe, for the scoped user only. Duplicate-card
   * detection across users is the app_card_active_elsewhere() SECURITY DEFINER function (0032).
   */
  billing_sync: { subject: 'user', description: 'Sync a user’s plan and limits from Stripe' },
  /** Notifications for one user (T-509). */
  notification_send: { subject: 'user', description: 'Send a notification to a user' },
  /**
   * Records email suppressions from SES bounce and complaint events (T-717): notify_suppress and
   * notify_soft_bounce only. No user: the address is a hash and the event belongs to no session.
   */
  notification_suppress: {
    subject: 'none',
    description: 'Suppress an email address after a bounce or complaint',
  },
  /**
   * The public unsubscribe redeem (T-717): calls notify_unsubscribe only, which resolves the
   * token to a user inside the definer. No user is named, so the scope is subjectless.
   */
  notification_unsubscribe: {
    subject: 'none',
    description: 'Redeem an unsubscribe link from an email',
  },
  /** Workflow steps acting for one user (T-107). */
  workflow_step: { subject: 'user', description: 'Run a durable workflow step for a user' },
  /** Sign-in lookup of a users row by its WorkOS id, before the user is known (T-103). Served by the app_auth_user_id() SECURITY DEFINER function (no cross-user policy). */
  auth_identity: { subject: 'none', description: 'Resolve a provider identity to a user id' },
  /** Auth audit events for accounts that do not exist or could not be identified (T-103, ASVS V16.3.1). */
  audit_auth_anon: { subject: 'none', description: 'Record auth events with no known user' },
  /** Finds due deletion requests across users (T-210). Policy: deletion_requests_scheduler. */
  deletion_scheduler: {
    subject: 'none',
    description: 'List and schedule account deletion requests',
  },
  /** Board refresh and job storage (T-301). Global tables only; no user rows. */
  discovery: { subject: 'none', description: 'Refresh public job boards and store postings' },
  /**
   * The enrichment batch workflow (T-713 part 3): reads and writes llm_batches only. The jobs it
   * marks and the budget hold it spends go through their own scopes (discovery, llm_ledger_shared).
   */
  enrich_batch: { subject: 'none', description: 'Track submitted enrichment batches' },
  /**
   * Maps a Gmail Pub/Sub push (mailbox address only) to its user (T-504, TM-INB-06). Served by the
   * app_gmail_mailbox_owner() SECURITY DEFINER function (migration 0020); no cross-user policy.
   */
  gmail_mailbox_lookup: {
    subject: 'none',
    description: 'Find which user owns a connected Gmail mailbox',
  },
  /**
   * Lists connected mailboxes due a polling sync or a watch renewal (T-504). Served by the
   * app_gmail_due_syncs() SECURITY DEFINER function (migration 0020), which returns user ids only.
   */
  gmail_scheduler: {
    subject: 'none',
    description: 'Find Gmail connections due a sync or watch renewal',
  },
  /**
   * Stores a verified Stripe webhook event and maps its customer to a user (T-508). The mapping is
   * the app_billing_customer_user() SECURITY DEFINER function (migration 0032); no cross-user policy.
   */
  billing_customer_lookup: {
    subject: 'none',
    description: 'Record a Stripe webhook event and find which user its customer belongs to',
  },
  /**
   * Nightly billing reconcile (T-508): lists the user ids to re-sync from Stripe through the
   * app_billing_reconcile_users() SECURITY DEFINER function (migration 0035); no cross-user policy.
   */
  billing_reconcile: {
    subject: 'none',
    description: 'List accounts whose plan should be re-checked with Stripe',
  },
  /**
   * Stripe meter reporter (T-508 section 8): lists user ids with usage still to report through the
   * app_billing_meter_users() SECURITY DEFINER function (migration 0040); no cross-user policy.
   * Each user's rows are then read and marked under `billing_sync` for that user.
   */
  billing_meter: {
    subject: 'none',
    description: 'List accounts with usage still to report to Stripe',
  },
  /**
   * Audio sweeper and voice health checks (T-602 sections 3 and 4): finds practice audio files older than 23 h 30 min across
   * users and clears the session link, then deletes the file row, through the
   * app_audio_sweep_due() and app_audio_sweep_done() SECURITY DEFINER functions (migration 0043);
   * no cross-user policy for the worker.
   */
  audio_sweep: {
    subject: 'none',
    description: 'Delete practice audio that is about to pass 24 hours; record voice health checks',
  },
  /**
   * Upload scan sweep (T-716 sections 5 and 6): finds pending files older than 24 h, and scans
   * requested over an hour ago that stalled, through the app_files_sweep_* SECURITY DEFINER
   * functions (migration 0056). Only `pending` rows are visible; no cross-user policy for the worker.
   */
  files_sweep: {
    subject: 'none',
    description: 'Delete uploads that were never scanned within 24 hours and retry stalled scans',
  },
  /**
   * Lists applications (any user) whose job has closed and that are still before submission
   * (T-706): the app_closed_job_applications() SECURITY DEFINER function (migration 0049) returns
   * user and application ids only. The worker then acts per user under `workflow_step`.
   */
  job_closure: {
    subject: 'none',
    description: 'Find applications that point at a closed job, and archive jobs nobody uses',
  },
  /**
   * Lists applications (any user) left in `drafted` with no workflow to move them on (T-956 part
   * 6): the app_stuck_drafted_applications() SECURITY DEFINER function (migration 0136, gate
   * app.drafted_recovery) returns user and application ids only. The worker then acts per user
   * under `workflow_step`.
   */
  drafted_recovery: {
    subject: 'none',
    description: 'Find applications whose preparation stopped before they were placed',
  },
  /**
   * Match fan-out (T-705 section 5): turns requested profiles and profiles with a newly enriched
   * job on one of their titles into match runs (per profile and database hour, at most one edit run
   * and one cycle run), through the app_match_fanout SECURITY DEFINER function (gate
   * app.match_fanout). It returns three counts, never a user id or a row; no cross-user policy for
   * the worker.
   */
  match_fanout: {
    subject: 'none',
    description: 'Enqueue match runs for profiles with new edits or new jobs',
  },
  /**
   * Operations snapshot (T-718 D5): reads aggregates for the dashboard gauges (outbox lag, dead
   * count, scheduler ages, board freshness, drafting backlog) through the app_ops_snapshot
   * SECURITY DEFINER function (gate app.ops_metrics). It returns numbers and catalog tokens,
   * never an id or a row; no cross-user policy for the worker, and it writes nothing.
   */
  ops_metrics: {
    subject: 'none',
    description: 'Read aggregate operations gauges for the dashboard',
  },
  /**
   * Send route health (T-959 part 2, D7): reads one window of send counts per hiring system and
   * route and records the day, through the two definer functions of migration 0109 (gate
   * app.send_health). They return counts, fit percentiles and an incident kind, never an id or a
   * row, and the record can only close a route.
   */
  send_health: {
    subject: 'none',
    description:
      'Measure automatic sends against hand sends per hiring system, and close a failing one',
  },
  /**
   * Extension sends nobody reported on (T-957 D6): the app_silent_extension_attempts() SECURITY
   * DEFINER function (migration t957_extension_sends, gate app.send_health) returns user and attempt
   * ids only. The worker then acts per user under `workflow_step`.
   */
  extension_sends: {
    subject: 'none',
    description: 'Find sends from a browser extension that stopped without a report',
  },
  /**
   * Audit export (CO-20, TM-OBS-02): copies audit_events and staff_audit_events to the Object Lock
   * store. Reads and moves the cursor only through the app_audit_export_* SECURITY DEFINER
   * functions (gate app.audit_export); the worker never sees a user id (the functions return
   * pseudonyms) and has no DML on any table involved.
   */
  audit_export: {
    subject: 'none',
    description: 'Export the audit trail, with pseudonymised user ids, to the Object Lock store',
  },
  /** Outbox delivery across users (T-107). Policy: outbox_drain. */
  outbox_drain: { subject: 'none', description: 'Deliver pending outbox messages' },
  /**
   * Scheduled job leases (T-703): claims a due job in job_runs and records its outcome. Policy:
   * job_runs_scheduler. The table holds job names and timings only, no user data.
   */
  job_scheduler: { subject: 'none', description: 'Claim and record scheduled job runs' },
  /**
   * Worker slots (T-702): a worker task leases a slot number and runs DBOS under that slot's executor
   * id; a sweep recovers slots nobody holds. Only the app_worker_slot_* SECURITY DEFINER functions
   * (migration 0077) touch worker_slots; the worker role has no privilege on it. Names, numbers and
   * timings only.
   */
  worker_slots: { subject: 'none', description: 'Lease worker slots and recover orphaned ones' },
  /**
   * Seed and version the global question intent catalog, and read the exemplar review queue
   * (T-205). Cross-user access is only the aggregate function app_intent_exemplar_candidates
   * (migration 0007); the scope cannot read observation rows.
   */
  intent_catalog: {
    subject: 'none',
    description: 'Version the question intent catalog and review exemplar candidates',
  },
  /**
   * The 15-minute sweep of employer claims on crawled jobs (T-967): calls only
   * app_employer_claim_sweep (SECURITY DEFINER), which releases a claim whose evidence went stale.
   */
  employer_claim_sweep: {
    subject: 'none',
    description: 'End employer claims whose domain, board or job no longer supports them',
  },
  /**
   * The 15-minute refresh of shared_candidate_card_stats (T-975): calls only
   * app_visibility_refresh_stats (SECURITY DEFINER). It reads no candidate row and no card.
   */
  visibility_stats: {
    subject: 'none',
    description: 'Refresh the counts of shared candidate cards',
  },
  /**
   * Saved-search matching (T-963 part 2): reads every live saved search, records the alerts found
   * and moves each search's `seen_seq`, in one transaction with one audit row. Scope policies on
   * saved_searches (select, update of seen_seq only) and saved_search_alerts (select, insert); the
   * names and the text of a search are never read.
   */
  saved_search_match: {
    subject: 'none',
    description: 'Match new jobs to saved searches and record the alerts',
  },
  /**
   * The every-minute expiry sweep and the reminder finder (T-975 part 3): calls only
   * app_visibility_expire and app_visibility_due_reminders (SECURITY DEFINER). They read no fact of a
   * candidate; the second returns user ids and a step number so the worker can notify each in their
   * own transaction.
   */
  visibility_expire: {
    subject: 'none',
    description: 'Remove expired shared candidate cards and find due reminders',
  },
  /**
   * The weekly terms watcher (T-953 part 2b): calls only terms_watch_last, terms_watch_record and
   * terms_watch_open_task (SECURITY DEFINER). It reads no row of its own and can reach no register
   * entry, confirmation or grant.
   */
  terms_watch: {
    subject: 'none',
    description: 'Record the weekly fetch of each terms page and open review tasks',
  },
  /**
   * Public recipient opt-out (T-604). Calls only app_contact_suppress() (a SECURITY DEFINER
   * function); the scope reads and writes no table rows and records no address.
   */
  contact_optout: {
    subject: 'none',
    description: 'Record a recipient’s opt-out from outreach by address hash',
  },
  /**
   * Break-glass review (T-512): records `breakglass.use` in the audit log of each user a break-glass
   * session touched, through app_breakglass_record_use() (migration 0040); no cross-user policy.
   */
  breakglass_review: {
    subject: 'none',
    description: 'Tell users that a break-glass session touched their data',
  },
  /**
   * Incident kill switches (T-510 CO-8): an operator turns a global switch on or off, or sets a
   * bulk revocation floor. Writes only `feature_flags` rows named in `GLOBAL_SWITCH_KEYS` or
   * `NOT_BEFORE_KEYS` (global table, no user rows). The API also reads the floors under it.
   */
  ops_switch: {
    subject: 'none',
    description: 'Turn a global incident switch or revocation floor on or off',
  },
  /**
   * Clearing an automatic scam flag on a posting (CO-16 part 2): a reviewer who decides a flagged
   * posting is fine. Calls only app_posting_auto_clear() (a SECURITY DEFINER function); the scope
   * reads and writes no table rows. No role can execute that function: the scope GUC is
   * caller-settable, so the only way to run it is support_clear_posting_flag (staff id, ticket,
   * closed-list reason, audit row, advisory lock, 20 an hour per staff member; autopilot_support
   * only), which opens this scope for the one call. The automatic flag itself is set under `discovery`.
   */
  posting_review: {
    subject: 'none',
    description: 'Clear an automatic scam flag on a posting after human review',
  },
  /**
   * Visitor sweep (T-863 D4): sees the ids of visitors idle for 24 hours and deletes them. The grants
   * keep the sealed column out of reach. Policies: guest_starts_sweep_*.
   */
  guest_sweep: {
    subject: 'none',
    description: 'Delete what visitors without an account said, 24 hours after their last action',
  },
  /** After a database restore (T-863 D10): deletes every visitor. Policies: guest_starts_restore_*. */
  guest_restore: {
    subject: 'none',
    description: 'Delete every visitor without an account from a restored database',
  },
  /**
   * The model budget of visitors without an account and their ledger rows (T-863 D7). Policies:
   * llm_calls_guest_insert, and the llm_budget_*_guest functions.
   */
  llm_guest: { subject: 'none', description: 'Hold and record visitors’ model calls' },
  /** Ledger rows for shared, user-less model calls (T-106). Policy: llm_calls_shared_insert. */
  llm_ledger_shared: { subject: 'none', description: 'Record shared job-enrichment model calls' },
} as const;

export type SystemScope = keyof typeof SYSTEM_SCOPES;
export type UserSubjectScope = {
  [K in SystemScope]: (typeof SYSTEM_SCOPES)[K]['subject'] extends 'user' ? K : never;
}[SystemScope];
export type SubjectlessScope = Exclude<SystemScope, UserSubjectScope>;

export function isSystemScope(value: string): value is SystemScope {
  return Object.hasOwn(SYSTEM_SCOPES, value);
}
