import type { TableRetention } from './retention.js';

/**
 * One rule per register table (docs/design/T-210.md section 4). `register` holds the register's
 * retention text verbatim; retention-rules.test.ts fails when either side changes alone.
 */
export const RETENTION_RULES: readonly TableRetention[] = [
  {
    table: 'users',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'user_settings',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'onboarding_steps',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'known_devices',
    register: '400 days after last seen',
    rule: { kind: 'age', column: 'last_seen_at', duration: { amount: 400, unit: 'days' } },
  },
  {
    table: 'extension_pairings',
    register: '90 days after revoke or expiry',
    rule: {
      kind: 'after',
      columns: ['revoked_at', 'expires_at'],
      duration: { amount: 90, unit: 'days' },
    },
  },
  {
    table: 'consents',
    register: 'life of account + 3 years (legal proof), then deleted',
    rule: { kind: 'deletion_proof' },
  },
  {
    table: 'profiles',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'profile_titles',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'profile_preferences',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'profile_resume_variants',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'profile_answer_overrides',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'experience_items',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'experience_facts',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'projects',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'skills',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'resume_imports',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'experience_notes',
    register: '24 hours after it was started',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 24, unit: 'hours' } },
  },
  {
    table: 'voice_profile',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'question_intents',
    register: 'versioned; never deleted',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'intent_lexicon',
    register: 'versioned',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'field_mapping_confirmations',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'question_answers',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'answers',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'application_drafts',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'application_answers',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'question_observations',
    register: '18 months, then aggregated',
    rule: {
      kind: 'aggregate_then_delete',
      column: 'created_at',
      duration: { amount: 18, unit: 'months' },
    },
  },
  {
    table: 'title_catalog',
    register: 'versioned',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'title_families',
    register: 'versioned',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'title_family_question_packs',
    register: 'versioned',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'seniority_levels',
    register: 'versioned',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'companies',
    register: 'kept; retired flag',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'company_boards',
    register: 'kept; retired flag',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'job_sources',
    register: 'kept',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'jobs',
    register:
      'closed jobs kept 2 years for analytics; the text of one nobody uses goes 30 days after it closed (T-827)',
    rule: { kind: 'age', column: 'closed_at', duration: { amount: 2, unit: 'years' } },
  },
  {
    table: 'invites',
    register: 'kept; deleting either account unlinks the pair',
    rule: { kind: 'keep', reason: 'a used code stays used; the foreign keys null both accounts' },
  },
  {
    table: 'job_roles',
    register: 'kept; a merged role stays and points at its survivor',
    rule: { kind: 'keep', reason: 'global reference data; a merged role keeps old links working' },
  },
  {
    table: 'public_roles',
    register: 'with its role; a closed row goes to gone after 90 days',
    rule: {
      kind: 'keep',
      reason: 'global read model of public data; the writer moves closed rows to gone',
    },
  },
  {
    table: 'public_companies',
    register: 'with its roles; removed when it has no public role',
    rule: {
      kind: 'keep',
      reason: 'global read model of public data; the writer deletes a company with no public role',
    },
  },
  {
    table: 'public_takedowns',
    register: 'kept; lifted rows stay for the record',
    rule: {
      kind: 'keep',
      reason: 'global record of a takedown request; lifting sets lifted_at, the row stays',
    },
  },
  {
    table: 'start_roles',
    register: 'with its search row; deleted when the role closes',
    rule: { kind: 'keep', reason: 'global read model; deleted with its search row (cascade)' },
  },
  {
    table: 'start_role_cards',
    register: 'a view over start_roles and the posting tables: no copy is kept',
    rule: {
      kind: 'keep',
      reason: 'a view: it stores nothing, its rows go with the tables it reads',
    },
  },
  {
    table: 'public_role_pages',
    register: 'a view over the public projection tables: no copy is kept',
    rule: {
      kind: 'keep',
      reason: 'a view: it stores nothing, its rows go with the tables it reads',
    },
  },
  {
    table: 'public_company_pages',
    register: 'a view over the public projection tables: no copy is kept',
    rule: {
      kind: 'keep',
      reason: 'a view: it stores nothing, its rows go with the tables it reads',
    },
  },
  {
    table: 'public_company_roles',
    register: 'a view over the public projection tables: no copy is kept',
    rule: {
      kind: 'keep',
      reason: 'a view: it stores nothing, its rows go with the tables it reads',
    },
  },
  {
    table: 'job_search',
    register: 'rebuilt from jobs; deleted when the role closes',
    rule: {
      kind: 'keep',
      reason: 'global read model; the writer deletes a closed role\u2019s row',
    },
  },
  {
    table: 'job_role_events',
    register: 'kept as long as the role',
    rule: { kind: 'keep', reason: 'append-only role history, no user data' },
  },
  {
    table: 'job_locations',
    register: 'with the job',
    rule: { kind: 'with_parent', parent: 'jobs' },
  },
  {
    table: 'geo_places',
    register: 'versioned; GeoNames cities15000 (CC BY 4.0)',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'job_enrichments',
    register: 'unreferenced rows deleted after 90 days (T-827)',
    rule: {
      kind: 'keep',
      reason: 'shared public-posting cache; swept by discovery.archive_jobs (T-827)',
    },
  },
  {
    table: 'job_raw',
    register: '90 days',
    rule: { kind: 'age', column: 'fetched_at', duration: { amount: 90, unit: 'days' } },
  },
  {
    table: 'posting_reports',
    register: 'with the job',
    rule: { kind: 'with_parent', parent: 'jobs' },
  },
  {
    table: 'posting_report_flags',
    register: 'with the job',
    rule: { kind: 'with_parent', parent: 'jobs' },
  },
  {
    table: 'job_requirements',
    register: 'with the job',
    rule: { kind: 'with_parent', parent: 'jobs' },
  },
  {
    table: 'job_knockouts',
    register: 'with the job',
    rule: { kind: 'with_parent', parent: 'jobs' },
  },
  {
    table: 'job_embeddings',
    register: 'with the job',
    rule: { kind: 'with_parent', parent: 'jobs' },
  },
  {
    table: 'saved_links',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'matches',
    register: 'until job closes + 1 year',
    rule: {
      kind: 'after_parent',
      parent: 'jobs',
      via: 'job_id',
      column: 'closed_at',
      duration: { amount: 1, unit: 'years' },
    },
  },
  {
    table: 'applications',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'application_events',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'artifacts',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'application_snapshots',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'form_schemas',
    register: 'versioned',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'field_mappings',
    register: 'versioned',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'needs_you_items',
    register: 'resolved items kept 1 year',
    rule: { kind: 'after', columns: ['resolved_at'], duration: { amount: 1, unit: 'years' } },
  },
  {
    table: 'attempt_traces',
    register: '30 days (D-16), S3 lifecycle rule',
    rule: {
      kind: 'age',
      column: 'created_at',
      duration: { amount: 30, unit: 'days' },
      objects: true,
    },
  },
  {
    table: 'gmail_connections',
    register: 'purged on disconnect',
    rule: { kind: 'on_event', event: 'disconnect' },
  },
  {
    table: 'gmail_connect_ledger',
    register: 'kept for the life of the Google project',
    rule: { kind: 'keep', reason: "Google's limit counts everyone who ever connected" },
  },
  {
    table: 'email_rules',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'email_events',
    register: '18 months',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 18, unit: 'months' } },
  },
  {
    table: 'undo_log',
    register: '30 days',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 30, unit: 'days' } },
  },
  {
    table: 'outcome_facts',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'recommendations',
    register: '1 year',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 1, unit: 'years' } },
  },
  {
    table: 'interview_items',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'interview_invitations',
    register: '18 months',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 18, unit: 'months' } },
  },
  {
    table: 'prep_packs',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'intro_requests',
    register: '30 days',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 30, unit: 'days' } },
  },
  {
    table: 'intro_versions',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'story_bank',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'auto_attempts',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'send_permits',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'practice_sessions',
    register: 'audio 24 h; rest until deleted',
    rule: {
      kind: 'on_event',
      event:
        'audio expires after 24 hours (object lifecycle); the row stays until the user deletes it',
    },
  },
  {
    table: 'outreach_crawls',
    register: '30 days',
    rule: { kind: 'age', column: 'crawled_at', duration: { amount: 30, unit: 'days' } },
  },
  {
    table: 'practice_schedule',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'system_checks',
    register: 'overwritten by each check',
    rule: {
      kind: 'keep',
      reason: 'one row per check, overwritten in place; holds no personal data',
    },
  },
  {
    table: 'agent_runs',
    register: '1 year',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 1, unit: 'years' } },
  },
  {
    table: 'agent_actions',
    register: '1 year',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 1, unit: 'years' } },
  },
  {
    table: 'outbound_drafts',
    register: '1 year',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 1, unit: 'years' } },
  },
  {
    table: 'contacts',
    register: '1 year after last use; deleted with the user',
    rule: { kind: 'age', column: 'updated_at', duration: { amount: 1, unit: 'years' } },
  },
  {
    table: 'contact_suppressions',
    register: 'kept indefinitely (opt-out proof)',
    rule: { kind: 'keep', reason: 'opt-out proof' },
  },
  {
    table: 'email_fingerprints',
    register: 'with the user; a contact row with its profile',
    rule: {
      kind: 'on_event',
      event:
        'account deletion removes the row through the users foreign key; a profile deletion removes its contact row (cascade)',
    },
  },
  {
    table: 'company_page_requests',
    register: '30 days after it was checked; with the account',
    rule: { kind: 'age', column: 'decided_at', duration: { amount: 30, unit: 'days' } },
  },
  {
    table: 'user_boards',
    register: 'with the account',
    rule: {
      kind: 'on_event',
      event: 'account deletion removes the row through the users foreign key (cascade)',
    },
  },
  {
    table: 'send_approvals',
    register: 'with the account; the history is send_approval.* rows in audit_events',
    rule: {
      kind: 'on_event',
      event:
        'account deletion removes the row through the users foreign key (cascade); withdrawal is an update, never a delete',
    },
  },
  {
    table: 'send_approval_profiles',
    register: 'with the approval',
    rule: {
      kind: 'on_event',
      event:
        'removed with its approval or its profile (cascade); replaced whole when the approval is granted or narrowed',
    },
  },
  {
    table: 'account_flags',
    register: 'with the user',
    rule: {
      kind: 'on_event',
      event: 'account deletion removes the row through the users foreign key (cascade)',
    },
  },
  {
    table: 'notification_unsubscribe_tokens',
    register: 'with the user (deleted with the account)',
    rule: {
      kind: 'on_event',
      event: 'account deletion removes the row through the users foreign key (cascade)',
    },
  },
  {
    table: 'email_suppressions',
    register: 'kept indefinitely (delivery proof)',
    rule: {
      kind: 'keep',
      reason: 'delivery proof: an address that bounced or complained is never mailed again',
    },
  },
  {
    table: 'email_soft_bounces',
    register: '7 days (pruned on write)',
    rule: {
      kind: 'on_event',
      event: 'notify_soft_bounce prunes rows older than 7 days on every write',
    },
  },
  {
    table: 'portfolio_sites',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'files',
    register: 'with the owning record',
    rule: { kind: 'with_parent', parent: 'the owning record' },
  },
  {
    table: 'export_jobs',
    register: 'archive 7 days, row 1 year',
    rule: {
      kind: 'age',
      column: 'created_at',
      duration: { amount: 1, unit: 'years' },
      objects: true,
    },
  },
  {
    table: 'deletion_requests',
    register: '3 years (proof of deletion)',
    rule: {
      kind: 'after',
      columns: ['completed_at'],
      duration: { amount: 3, unit: 'years' },
      status: { column: 'status', in: ['completed'] },
    },
  },
  {
    table: 'audit_events',
    register: '3 years; user-subject rows deleted with the user except deletion proof',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 3, unit: 'years' } },
  },
  {
    table: 'llm_calls',
    register: '18 months',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 18, unit: 'months' } },
  },
  {
    table: 'llm_spend_days',
    register: '35 days (pruned by llm_budget_reserve)',
    rule: {
      kind: 'on_event',
      event: 'llm_budget_reserve prunes days older than 35 days; user rows go with the account',
    },
  },
  {
    table: 'llm_reservations',
    register: '2 days (pruned by llm_budget_reserve)',
    rule: {
      kind: 'on_event',
      event:
        'llm_budget_reserve prunes reservations older than 2 days; user rows go with the account',
    },
  },
  {
    table: 'user_audit_salts',
    register: 'deleted with the user (cascade)',
    rule: { kind: 'with_parent', parent: 'users' },
  },
  {
    table: 'audit_export_cursor',
    register: 'kept',
    rule: { kind: 'keep', reason: 'one row per export stream; holds no user data' },
  },
  {
    table: 'audit_export_days',
    register: 'kept',
    rule: { kind: 'keep', reason: 'per-day exported counts for the reconciliation; no user data' },
  },
  {
    table: 'submission_terms_confirmations',
    register: 'kept (proof of what allowed a send)',
    rule: { kind: 'keep', reason: 'proof of which confirmation allowed a send; no user data' },
  },
  {
    table: 'terms_page_snapshots',
    register: 'newest 12 per page',
    rule: {
      kind: 'keep',
      reason:
        'the weekly watcher keeps the newest 12 fetches of each terms page; public text, no user data',
    },
  },
  {
    table: 'terms_review_tasks',
    register: 'kept',
    rule: { kind: 'keep', reason: 'a record of each re-read; no user data' },
  },
  {
    table: 'llm_batches',
    register: '30 days',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 30, unit: 'days' } },
  },
  {
    table: 'llm_response_cache',
    register: '30 days',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 30, unit: 'days' } },
  },
  {
    table: 'usage_ledger',
    register: '7 years (billing records)',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 7, unit: 'years' } },
  },
  {
    table: 'subscriptions',
    register: '7 years (billing records)',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 7, unit: 'years' } },
  },
  {
    table: 'entitlements',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'billing_customers',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'payment_fingerprints',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'billing_card_exceptions',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'stripe_webhook_events',
    register: '90 days',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 90, unit: 'days' } },
  },
  {
    table: 'feature_flags',
    register: 'kept',
    rule: { kind: 'keep', reason: 'global reference data' },
  },
  {
    table: 'job_runs',
    register: 'kept (one row per scheduled job)',
    rule: { kind: 'keep', reason: 'one scheduler lease row per job name; no user data' },
  },
  {
    table: 'worker_slots',
    register: 'kept (a handful of rows per worker role)',
    rule: {
      kind: 'keep',
      reason: 'one executor slot lease row per worker role and slot; no user data',
    },
  },
  {
    table: 'feature_flag_overrides',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'outbox',
    register: '7 days after delivery',
    rule: {
      kind: 'after',
      columns: ['updated_at'],
      duration: { amount: 7, unit: 'days' },
      status: { column: 'status', in: ['delivered'] },
    },
  },
  {
    table: 'dbos_workflow_state',
    register: '30 days after completion',
    rule: {
      kind: 'after',
      columns: ['updated_at'],
      duration: { amount: 30, unit: 'days' },
      status: { column: 'status', in: ['SUCCESS', 'ERROR', 'CANCELLED'] },
    },
  },
  {
    table: 'notifications',
    register: '90 days',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 90, unit: 'days' } },
  },
  {
    table: 'push_subscriptions',
    register: 'until revoked or expired',
    rule: { kind: 'on_event', event: 'revoked or expired' },
  },
  {
    table: 'staff_users',
    register: 'employment + 1 year',
    rule: { kind: 'keep', reason: 'employment + 1 year, removed by hand', manual: true },
  },
  {
    table: 'staff_security_keys',
    register: 'employment + 1 year',
    rule: { kind: 'keep', reason: 'employment + 1 year, removed by hand', manual: true },
  },
  {
    table: 'staff_enrolments',
    register: '30 days after expiry',
    rule: {
      kind: 'keep',
      reason: 'a handful of rows, cleared by hand 30 days after expiry',
      manual: true,
    },
  },
  {
    table: 'staff_audit_events',
    register: '3 years',
    rule: {
      kind: 'keep',
      reason: 'append-only audit trail, reviewed by hand after 3 years',
      manual: true,
    },
  },
  {
    table: 'support_access_grants',
    register: '3 years',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 3, unit: 'years' } },
  },
  {
    table: 'employer_users',
    register: 'until the organisation or the employer user is removed',
    rule: {
      kind: 'keep',
      reason: 'removed with the organisation or employer user, by hand',
      manual: true,
    },
  },
  {
    table: 'employer_orgs',
    register: 'until the organisation or the employer user is removed',
    rule: {
      kind: 'keep',
      reason: 'removed with the organisation or employer user, by hand',
      manual: true,
    },
  },
  {
    table: 'employer_memberships',
    register: 'until the organisation or the employer user is removed',
    rule: {
      kind: 'keep',
      reason: 'removed with the organisation or employer user, by hand',
      manual: true,
    },
  },
  {
    table: 'employer_invitations',
    register: '7 days pending, then kept with the organisation',
    rule: { kind: 'keep', reason: 'kept with the organisation, removed by hand', manual: true },
  },
  {
    table: 'guest_starts',
    register: '24 hours after the last action',
    rule: {
      kind: 'on_event',
      event: 'privacy.guest_sweep every 15 minutes; also "Clear everything", sign-up and a restore',
    },
  },
  {
    table: 'employer_domain_claims',
    register: 'until the organisation is removed',
    rule: { kind: 'keep', reason: 'removed with the organisation, by hand', manual: true },
  },
  {
    table: 'org_affiliations',
    register: 'until the organisation is removed',
    rule: { kind: 'keep', reason: 'removed with the organisation, by hand', manual: true },
  },
  {
    table: 'employer_verification_disputes',
    register: 'until the organisation is removed',
    rule: { kind: 'keep', reason: 'removed with the organisation, by hand', manual: true },
  },
  {
    table: 'employer_audit_events',
    register: '3 years',
    rule: {
      kind: 'keep',
      reason: '3 years; the purge needs the employer worker role, added with T-965 part 2',
      manual: true,
    },
  },
  {
    table: 'employer_permissions',
    register: 'kept as proof after withdrawal, removed with the organisation, by hand',
    rule: {
      kind: 'keep',
      reason: 'kept as proof of what was agreed, removed by hand',
      manual: true,
    },
  },
  {
    table: 'events',
    register: 'life of the host organisation; removed with it, by hand',
    rule: {
      kind: 'keep',
      reason: 'kept with the host organisation, removed by hand',
      manual: true,
    },
  },
  {
    table: 'employer_claimed_jobs',
    register: 'kept with the organisation, removed with it, by hand',
    rule: { kind: 'keep', reason: 'kept with the organisation, removed by hand', manual: true },
  },
  {
    table: 'employer_link_requests',
    register: '90 days after it ends, then removed',
    rule: { kind: 'age', column: 'terminal_at', duration: { amount: 90, unit: 'days' } },
  },
  {
    table: 'event_orgs',
    register: 'with the event',
    rule: { kind: 'with_parent', parent: 'events' },
  },
  {
    table: 'event_booths',
    register: 'with the event',
    rule: { kind: 'with_parent', parent: 'events' },
  },
  {
    table: 'event_booth_jobs',
    register: 'with the event',
    rule: { kind: 'with_parent', parent: 'event_booths' },
  },
  {
    table: 'event_sessions',
    register: 'with the event',
    rule: { kind: 'with_parent', parent: 'events' },
  },
  {
    table: 'event_registrations',
    register: '12 months after it was made, for the met list',
    rule: { kind: 'age', column: 'created_at', duration: { amount: 12, unit: 'months' } },
  },
  {
    table: 'event_slots',
    register: '90 days after the event ends',
    rule: {
      kind: 'after_parent',
      parent: 'events',
      via: 'event_id',
      column: 'ends_at',
      duration: { amount: 90, unit: 'days' },
    },
  },
  {
    table: 'event_bookings',
    register: '90 days after the event ends',
    rule: {
      kind: 'after_parent',
      parent: 'events',
      via: 'event_id',
      column: 'ends_at',
      duration: { amount: 90, unit: 'days' },
    },
  },
  {
    table: 'event_waitlist',
    register: '90 days after the event ends',
    rule: {
      kind: 'after_parent',
      parent: 'events',
      via: 'event_id',
      column: 'ends_at',
      duration: { amount: 90, unit: 'days' },
    },
  },
  {
    table: 'employer_jobs',
    register: 'with the organisation; removed with it, by hand',
    rule: { kind: 'keep', reason: 'kept with the organisation, removed by hand', manual: true },
  },
  {
    table: 'employer_form_drafts',
    register: 'with the organisation; removed with it, by hand',
    rule: { kind: 'keep', reason: 'kept with the organisation, removed by hand', manual: true },
  },
  {
    table: 'employer_form_versions',
    register: 'while the job is kept, and while any application points at it',
    rule: {
      kind: 'keep',
      reason: 'append-only; kept while its job or any application that answered it is kept',
      manual: true,
    },
  },
  {
    table: 'employer_self_id_tallies',
    register: "with the job; a candidate's deletion takes their answers back out (T-969)",
    rule: {
      kind: 'keep',
      reason: 'counters only, no row about a person; removed with the job (T-969 decrements them)',
    },
  },
  {
    table: 'employer_self_id_snapshots',
    register: 'with the job',
    rule: { kind: 'keep', reason: 'suppressed counts only; removed with the job' },
  },
  {
    table: 'shared_test_copies',
    register: 'none (no rows outside tests)',
    rule: { kind: 'keep', reason: 'test stand-in; no rows outside tests (T-969 replaces it)' },
  },
  {
    table: 'saved_searches',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'user_role_marks',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'saved_search_alerts',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'saved_search_boards',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'mail_addresses',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'mail_rule_targets',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'mail_address_hashes',
    register: 'for good: an address is never given twice',
    rule: { kind: 'keep', reason: 'a keyed hash without a person, so that nobody gets it again' },
  },
  {
    table: 'mail_address_refusals',
    register: 'with the board',
    rule: { kind: 'keep', reason: 'a board and what its form refused, without a person or a time' },
  },
  {
    table: 'employer_answers',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'send_presses',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'candidate_visibility',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'candidate_visibility_blocks',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'shared_candidate_cards',
    register: 'until withdrawal or expiry (60 days), then deleted',
    rule: {
      kind: 'keep',
      reason: 'the card definers delete it on withdrawal or expiry; it holds no user id',
    },
  },
  {
    table: 'shared_candidate_card_stats',
    register: 'overwritten every 15 minutes',
    rule: { kind: 'keep', reason: 'counts only, overwritten every 15 minutes; no user data' },
  },
  {
    table: 'crawl_host_holds',
    register: 'overwritten; an expired row is ignored',
    rule: { kind: 'keep', reason: 'one row per host, overwritten; holds no user data' },
  },
  {
    table: 'posting_detail_queue',
    register: 'until the detail is read, or its job or board is removed',
    rule: {
      kind: 'keep',
      reason: 'crawl state, removed when the detail is read or with its job; holds no user data',
    },
  },
  {
    table: 'posting_quarantine',
    register:
      'until the posting reads again, leaves the listing, its board is removed, or 90 days after it was last listed',
    rule: { kind: 'age', column: 'last_seen_at', duration: { amount: 90, unit: 'days' } },
  },
  {
    table: 'board_proposals',
    register: 'kept',
    rule: { kind: 'keep', reason: 'a proposal waits for a person to decide; no user data' },
  },
  {
    table: 'crawl_board_events',
    register: '1 year',
    // Migration 0114: the append-only trigger lets the retention scope delete a row past this age.
    rule: { kind: 'age', column: 'created_at', duration: { amount: 1, unit: 'years' } },
  },
  {
    table: 'crawl_board_runs',
    register: '30 days',
    // The ledger migration (T-828 D2): the append-only trigger lets the retention scope delete a row past this age.
    rule: { kind: 'age', column: 'ended_at', duration: { amount: 30, unit: 'days' } },
  },
  {
    table: 'source_candidates',
    register: 'kept',
    rule: { kind: 'keep', reason: 'the history of the source registry; holds no user data' },
  },
  {
    table: 'source_finder_reports',
    register: 'kept',
    rule: { kind: 'keep', reason: 'weekly counts of the source finder; holds no user data' },
  },
  {
    table: 'source_finder_runs',
    register: '90 days',
    rule: { kind: 'age', column: 'started_at', duration: { amount: 90, unit: 'days' } },
  },
  {
    table: 'auto_runner_slots',
    register: 'kept',
    rule: { kind: 'keep', reason: 'a fixed set of places per hiring system (T-759); no user data' },
  },
  {
    table: 'step_fill_sessions',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'step_fills',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'step_fill_checks',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'fill_notices_seen',
    register: 'until the user deletes it or the account (crypto-shred, D-16)',
    rule: { kind: 'account_lifetime' },
  },
  {
    table: 'fill_switches',
    register: 'kept',
    rule: { kind: 'keep', reason: 'one row per person-sends hiring system; no user data' },
  },
  {
    table: 'fill_pilot_results',
    register: 'kept',
    rule: {
      kind: 'keep',
      reason: 'append-only operator evidence for opening a fill switch (T-754); no user data',
    },
  },
  {
    table: 'crawl_latency_hourly',
    register: '90 days',
    rule: { kind: 'age', column: 'hour', duration: { amount: 90, unit: 'days' } },
  },
  {
    table: 'crawl_measures',
    register: '400 days',
    rule: { kind: 'age', column: 'hour', duration: { amount: 400, unit: 'days' } },
  },
  {
    table: 'send_routes',
    register: 'kept',
    rule: { kind: 'keep', reason: 'one row per hiring system and route; no user data' },
  },
  {
    table: 'send_pilot_owner',
    register: 'kept',
    rule: { kind: 'keep', reason: 'one row naming the pilot account an operator chose' },
  },
  {
    table: 'send_pilot_census',
    register: 'kept',
    rule: {
      kind: 'keep',
      reason: 'append-only operator evidence for opening a route (T-959); no user data',
    },
  },
  {
    table: 'send_pilot_run_measures',
    register: 'kept',
    rule: {
      kind: 'keep',
      reason:
        'append-only operator evidence of what a watched runner attempt cost (T-759): minutes, image size and the check met, no user data',
    },
  },
  {
    table: 'send_pilot_runs',
    register: 'kept',
    rule: {
      kind: 'keep',
      reason:
        'append-only operator evidence for opening a route (T-959): attempt ids and verdicts, no answers',
    },
  },
  {
    table: 'send_pilot_reviews',
    register: 'kept',
    rule: {
      kind: 'keep',
      reason: 'append-only operator evidence for opening a route (T-959); no user data',
    },
  },
  {
    table: 'deploy_state',
    register: 'kept',
    rule: { kind: 'keep', reason: 'one row naming the deployed commit' },
  },
  {
    table: 'send_route_health',
    register: 'kept',
    rule: {
      kind: 'keep',
      reason: 'append-only daily counts behind each automatic-send close (T-959); no user data',
    },
  },
];
