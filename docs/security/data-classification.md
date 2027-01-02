# Data classification register

Generated from `register/classification.py` by `tools/gen.py`; edit the register, not this file. T-101 builds the schema against this register and a CI test keeps them in step.

## 1. Classes and handling rules

| Class | Meaning | At rest | In transit / to models | Logs and traces | Access |
|---|---|---|---|---|---|
| **S3** special category | EEO race/ethnicity/gender, disability, veteran, criminal history, date of birth, government IDs, and objects that contain them (traces, exports, submitted-answer snapshots) | Field-level AES-256-GCM with the user's DEK (row id as AAD); objects DEK-encrypted before upload | Never to any model (`never_llm`); decrypted only in the fill-plan builder or an export the user requested with step-up | Never logged, not even redacted | Owner only; support never; view audited |
| **S2** sensitive PII | Contact details, resume files, work authorization, salary, location, email metadata, third-party contacts, credentials | RDS/S3 encryption with KMS; credentials (K) with a dedicated KMS key; identifiers that only need matching stored as keyed hashes (H) | TLS 1.2+; only to model routes that declare the field, and never if flagged N | Redacted by the logger | Owner via RLS; support only with a user grant |
| **S1** user content | Experience facts, answers that are not S2/S3, tailored materials, preferences, scores, ids, timestamps | Storage-level encryption | Model routes that declare the field | Allowed as ids/enums; free text redacted | Owner via RLS |
| **S0** public | Job postings, boards, companies, title catalog, intent taxonomy | Storage-level encryption | Unrestricted | Allowed | All users read; only workers write |

Flags: **E** field-level DEK encryption (`enc_*`), **K** dedicated KMS key, **H** keyed hash only, **N** `never_llm`, **U** untrusted third-party text (prompt-injection carrier; read only by tool-less, schema-only routes), **P** pointer (class is that of the referenced object), **F** free text or user-authored content (never readable by the analytics role).

Free-text S1 fields can hold anything a user types. They are treated as S1 by default; the redacting logger never prints free text at all, and user content is never used for cross-user analytics.

## 2. Summary

201 tables, 2199 columns: 5 S3, 111 S2, 1139 S1, 944 S0.

| Table | Domain | Owner | RLS | Highest class | Owning item | Retention |
|---|---|---|---|---|---|---|
| [`users`](#users) | Identity | user | yes | S2 | T-101 | until the user deletes it or the account (crypto-shred, D-16) |
| [`user_settings`](#user_settings) | Identity | user | yes | S1 | T-101 | until the user deletes it or the account (crypto-shred, D-16) |
| [`onboarding_steps`](#onboarding_steps) | Identity | user | yes | S1 | T-208 | until the user deletes it or the account (crypto-shred, D-16) |
| [`known_devices`](#known_devices) | Identity | user | yes | S1 | T-510 | 400 days after last seen |
| [`extension_pairings`](#extension_pairings) | Identity | user | yes | S2 | T-103 | 90 days after revoke or expiry |
| [`consents`](#consents) | Identity | user | yes | S2 | T-210 | life of account + 3 years (legal proof), then deleted |
| [`profiles`](#profiles) | Profiles | user | yes | S2 | T-202 | until the user deletes it or the account (crypto-shred, D-16) |
| [`profile_titles`](#profile_titles) | Profiles | user | yes | S1 | T-202 | until the user deletes it or the account (crypto-shred, D-16) |
| [`profile_preferences`](#profile_preferences) | Profiles | user | yes | S2 | T-204 | until the user deletes it or the account (crypto-shred, D-16) |
| [`profile_resume_variants`](#profile_resume_variants) | Profiles | user | yes | S2 | T-202 | until the user deletes it or the account (crypto-shred, D-16) |
| [`profile_answer_overrides`](#profile_answer_overrides) | Profiles | user | yes | S3 | T-202 | until the user deletes it or the account (crypto-shred, D-16) |
| [`experience_items`](#experience_items) | Experience | user | yes | S2 | T-203 | until the user deletes it or the account (crypto-shred, D-16) |
| [`experience_facts`](#experience_facts) | Experience | user | yes | S2 | T-203 | until the user deletes it or the account (crypto-shred, D-16) |
| [`projects`](#projects) | Experience | user | yes | S1 | T-203 | until the user deletes it or the account (crypto-shred, D-16) |
| [`skills`](#skills) | Experience | user | yes | S1 | T-203 | until the user deletes it or the account (crypto-shred, D-16) |
| [`resume_imports`](#resume_imports) | Experience | user | yes | S2 | T-203 | until the user deletes it or the account (crypto-shred, D-16) |
| [`experience_notes`](#experience_notes) | Experience | user | yes | S2 | T-741 | 24 hours after it was started |
| [`voice_profile`](#voice_profile) | Experience | user | yes | S1 | T-209 | until the user deletes it or the account (crypto-shred, D-16) |
| [`question_intents`](#question_intents) | Answers | global | no | S0 | T-205 | versioned; never deleted |
| [`intent_lexicon`](#intent_lexicon) | Answers | global | no | S0 | T-205 | versioned |
| [`answers`](#answers) | Answers | user | yes | S3 | T-206 | until the user deletes it or the account (crypto-shred, D-16) |
| [`field_mapping_confirmations`](#field_mapping_confirmations) | Answers | user | yes | S1 | T-956 | until the user deletes it or the account (crypto-shred, D-16) |
| [`question_answers`](#question_answers) | Answers | user | yes | S2 | T-956 | until the user deletes it or the account (crypto-shred, D-16) |
| [`application_answers`](#application_answers) | Answers | user | yes | S2 | T-404 | until the user deletes it or the account (crypto-shred, D-16) |
| [`question_observations`](#question_observations) | Answers | user | yes | S1 | T-205 | 18 months, then aggregated |
| [`title_catalog`](#title_catalog) | Catalog | global | no | S0 | T-201 | versioned |
| [`title_families`](#title_families) | Catalog | global | no | S0 | T-201 | versioned |
| [`title_family_question_packs`](#title_family_question_packs) | Catalog | global | no | S0 | T-207 | versioned |
| [`seniority_levels`](#seniority_levels) | Catalog | global | no | S0 | T-201 | versioned |
| [`companies`](#companies) | Discovery | global | no | S1 | T-304 | kept; retired flag |
| [`company_boards`](#company_boards) | Discovery | global | no | S0 | T-304 | kept; retired flag |
| [`board_proposals`](#board_proposals) | Discovery | global | no | S0 | T-829 | kept |
| [`crawl_host_holds`](#crawl_host_holds) | Discovery | global | no | S0 | T-950 | overwritten; an expired row is ignored |
| [`crawl_board_events`](#crawl_board_events) | Discovery | global | no | S0 | T-950 | 1 year |
| [`crawl_board_runs`](#crawl_board_runs) | Discovery | global | no | S0 | T-828 | 30 days |
| [`crawl_latency_hourly`](#crawl_latency_hourly) | Discovery | global | no | S0 | T-828 | 90 days |
| [`crawl_measures`](#crawl_measures) | Discovery | global | no | S0 | T-828 | 400 days |
| [`job_sources`](#job_sources) | Discovery | global | no | S0 | T-301 | kept |
| [`jobs`](#jobs) | Discovery | global | no | S0 | T-306 | closed jobs kept 2 years for analytics; the text of one nobody uses goes 30 days after it closed (T-827) |
| [`job_locations`](#job_locations) | Discovery | global | no | S0 | T-306 | with the job |
| [`geo_places`](#geo_places) | Discovery | global | no | S0 | T-306 | versioned; GeoNames cities15000 (CC BY 4.0) |
| [`job_enrichments`](#job_enrichments) | Discovery | global | no | S0 | T-306 | unreferenced rows deleted after 90 days (T-827) |
| [`job_raw`](#job_raw) | Discovery | global | no | S0 | T-301 | 90 days |
| [`job_requirements`](#job_requirements) | Discovery | global | no | S0 | T-306 | with the job |
| [`job_knockouts`](#job_knockouts) | Discovery | global | no | S0 | T-306 | with the job |
| [`job_embeddings`](#job_embeddings) | Discovery | global | no | S0 | T-308 | with the job |
| [`saved_links`](#saved_links) | Discovery | user | yes | S1 | T-408 | until the user deletes it or the account (crypto-shred, D-16) |
| [`matches`](#matches) | Matching | user | yes | S1 | T-309 | until job closes + 1 year |
| [`posting_reports`](#posting_reports) | Matching | user | yes | S1 | T-301 | with the job |
| [`posting_report_flags`](#posting_report_flags) | Matching | global | no | S1 | T-301 | with the job |
| [`applications`](#applications) | Applying | user | yes | S1 | T-107 | until the user deletes it or the account (crypto-shred, D-16) |
| [`application_events`](#application_events) | Applying | user | yes | S1 | T-107 | until the user deletes it or the account (crypto-shred, D-16) |
| [`send_approvals`](#send_approvals) | Applying | user | yes | S1 | T-955 | with the account; the history is send_approval.* rows in audit_events |
| [`send_approval_profiles`](#send_approval_profiles) | Applying | user | yes | S1 | T-955 | with the approval |
| [`artifacts`](#artifacts) | Applying | user | yes | S2 | T-411 | until the user deletes it or the account (crypto-shred, D-16) |
| [`application_drafts`](#application_drafts) | Applying | user | yes | S2 | T-412 | until the user deletes it or the account (crypto-shred, D-16) |
| [`application_snapshots`](#application_snapshots) | Applying | user | yes | S3 | T-411 | until the user deletes it or the account (crypto-shred, D-16) |
| [`form_schemas`](#form_schemas) | Applying | global | no | S0 | T-405 | versioned |
| [`field_mappings`](#field_mappings) | Applying | global | no | S0 | T-405 | versioned |
| [`needs_you_items`](#needs_you_items) | Applying | user | yes | S2 | T-410 | resolved items kept 1 year |
| [`attempt_traces`](#attempt_traces) | Applying | user | yes | S3 | T-405 | 30 days (D-16), S3 lifecycle rule |
| [`auto_attempts`](#auto_attempts) | Applying | user | yes | S2 | T-409 | until the user deletes it or the account (crypto-shred, D-16) |
| [`send_permits`](#send_permits) | Applying | user | yes | S2 | T-957 | until the user deletes it or the account (crypto-shred, D-16) |
| [`gmail_connections`](#gmail_connections) | Inbox | user | yes | S2 | T-504 | purged on disconnect |
| [`gmail_connect_ledger`](#gmail_connect_ledger) | Inbox | global | no | S0 | T-1018 | kept for the life of the Google project |
| [`email_rules`](#email_rules) | Inbox | user | yes | S2 | T-501 | until the user deletes it or the account (crypto-shred, D-16) |
| [`email_events`](#email_events) | Inbox | user | yes | S2 | T-504 | 18 months |
| [`undo_log`](#undo_log) | Inbox | user | yes | S1 | T-504 | 30 days |
| [`outcome_facts`](#outcome_facts) | Insights | user | yes | S1 | T-507 | until the user deletes it or the account (crypto-shred, D-16) |
| [`recommendations`](#recommendations) | Insights | user | yes | S1 | T-507 | 1 year |
| [`interview_items`](#interview_items) | Coach/agents | user | yes | S2 | T-506 | until the user deletes it or the account (crypto-shred, D-16) |
| [`interview_invitations`](#interview_invitations) | Coach/agents | user | yes | S2 | T-847 | 18 months |
| [`intro_versions`](#intro_versions) | Coach/agents | user | yes | S1 | T-846 | until the user deletes it or the account (crypto-shred, D-16) |
| [`intro_requests`](#intro_requests) | Coach/agents | user | yes | S2 | T-846 | 30 days |
| [`prep_packs`](#prep_packs) | Coach/agents | user | yes | S1 | T-601 | until the user deletes it or the account (crypto-shred, D-16) |
| [`story_bank`](#story_bank) | Coach/agents | user | yes | S1 | T-601 | until the user deletes it or the account (crypto-shred, D-16) |
| [`practice_sessions`](#practice_sessions) | Coach/agents | user | yes | S2 | T-602 | audio 24 h; rest until deleted |
| [`practice_schedule`](#practice_schedule) | Coach/agents | user | yes | S1 | T-602 | until the user deletes it or the account (crypto-shred, D-16) |
| [`system_checks`](#system_checks) | Platform | global | no | S0 | T-602 | overwritten by each check |
| [`agent_runs`](#agent_runs) | Coach/agents | user | yes | S1 | T-607 | 1 year |
| [`agent_actions`](#agent_actions) | Coach/agents | user | yes | S2 | T-607 | 1 year |
| [`outbound_drafts`](#outbound_drafts) | Coach/agents | user | yes | S2 | T-607 | 1 year |
| [`contacts`](#contacts) | Coach/agents | user | yes | S2 | T-604 | 1 year after last use; deleted with the user |
| [`outreach_crawls`](#outreach_crawls) | Coach/agents | user | yes | S1 | T-604 | 30 days |
| [`contact_suppressions`](#contact_suppressions) | Coach/agents | system | no | S2 | T-604 | kept indefinitely (opt-out proof) |
| [`portfolio_sites`](#portfolio_sites) | Coach/agents | user | yes | S1 | T-605 | until the user deletes it or the account (crypto-shred, D-16) |
| [`files`](#files) | Platform | user | yes | S2 | T-109 | with the owning record |
| [`export_jobs`](#export_jobs) | Platform | user | yes | S3 | T-210 | archive 7 days, row 1 year |
| [`deletion_requests`](#deletion_requests) | Platform | system | no | S1 | T-210 | 3 years (proof of deletion) |
| [`audit_events`](#audit_events) | Platform | user | yes | S2 | T-105 | 3 years; user-subject rows deleted with the user except deletion proof |
| [`llm_calls`](#llm_calls) | Platform | user | yes | S1 | T-106 | 18 months |
| [`job_runs`](#job_runs) | Platform | system | yes | S0 | T-703 | kept (one row per scheduled job) |
| [`worker_slots`](#worker_slots) | Platform | system | no | S0 | T-702 | kept (a handful of rows per worker role) |
| [`llm_spend_days`](#llm_spend_days) | Platform | system | no | S1 | T-712 | 35 days (pruned by llm_budget_reserve) |
| [`llm_reservations`](#llm_reservations) | Platform | system | no | S1 | T-712 | 2 days (pruned by llm_budget_reserve) |
| [`llm_batches`](#llm_batches) | Platform | system | no | S0 | T-713 | 30 days |
| [`llm_response_cache`](#llm_response_cache) | Platform | system | no | S1 | T-712 | 30 days |
| [`usage_ledger`](#usage_ledger) | Platform | user | yes | S1 | T-508 | 7 years (billing records) |
| [`subscriptions`](#subscriptions) | Platform | user | yes | S2 | T-508 | 7 years (billing records) |
| [`entitlements`](#entitlements) | Platform | user | yes | S2 | T-508 | until the user deletes it or the account (crypto-shred, D-16) |
| [`billing_customers`](#billing_customers) | Platform | system | no | S2 | T-508 | until the user deletes it or the account (crypto-shred, D-16) |
| [`payment_fingerprints`](#payment_fingerprints) | Platform | system | no | S2 | T-508 | until the user deletes it or the account (crypto-shred, D-16) |
| [`billing_card_exceptions`](#billing_card_exceptions) | Platform | system | no | S2 | T-508 | until the user deletes it or the account (crypto-shred, D-16) |
| [`stripe_webhook_events`](#stripe_webhook_events) | Platform | system | no | S2 | T-508 | 90 days |
| [`feature_flags`](#feature_flags) | Platform | global | no | S0 | T-111 | kept |
| [`feature_flag_overrides`](#feature_flag_overrides) | Platform | user | yes | S1 | T-111 | until the user deletes it or the account (crypto-shred, D-16) |
| [`outbox`](#outbox) | Platform | system | yes | S1 | T-107 | 7 days after delivery |
| [`dbos_workflow_state`](#dbos_workflow_state) | Platform | system | no | S1 | T-107 | 30 days after completion |
| [`notifications`](#notifications) | Platform | user | yes | S1 | T-509 | 90 days |
| [`push_subscriptions`](#push_subscriptions) | Platform | user | yes | S2 | T-509 | until revoked or expired |
| [`email_fingerprints`](#email_fingerprints) | Platform | user | yes | S2 | T-510 | with the user; a contact row with its profile |
| [`account_flags`](#account_flags) | Platform | system | no | S1 | T-510 | with the user |
| [`notification_unsubscribe_tokens`](#notification_unsubscribe_tokens) | Platform | system | yes | S2 | T-717 | with the user (deleted with the account) |
| [`email_suppressions`](#email_suppressions) | Platform | system | yes | S2 | T-717 | kept indefinitely (delivery proof) |
| [`email_soft_bounces`](#email_soft_bounces) | Platform | system | yes | S2 | T-717 | 7 days (pruned on write) |
| [`staff_users`](#staff_users) | Platform | system | no | S2 | T-512 | employment + 1 year |
| [`staff_security_keys`](#staff_security_keys) | Platform | system | no | S2 | T-512 | employment + 1 year |
| [`staff_enrolments`](#staff_enrolments) | Platform | system | no | S2 | T-512 | 30 days after expiry |
| [`staff_audit_events`](#staff_audit_events) | Platform | system | no | S1 | T-512 | 3 years |
| [`submission_terms_confirmations`](#submission_terms_confirmations) | Platform | system | no | S1 | T-953 | kept (proof of what allowed a send) |
| [`terms_page_snapshots`](#terms_page_snapshots) | Platform | system | no | S0 | T-953 | newest 12 per page |
| [`terms_review_tasks`](#terms_review_tasks) | Platform | system | no | S1 | T-953 | kept |
| [`user_audit_salts`](#user_audit_salts) | Platform | system | no | S2 | T-112 | deleted with the user (cascade) |
| [`audit_export_cursor`](#audit_export_cursor) | Platform | system | no | S0 | T-112 | kept |
| [`audit_export_days`](#audit_export_days) | Platform | system | no | S0 | T-112 | kept |
| [`support_access_grants`](#support_access_grants) | Platform | user | yes | S1 | T-512 | 3 years |
| [`employer_users`](#employer_users) | Employer | system | yes | S2 | T-965 | until the organisation or the employer user is removed |
| [`employer_orgs`](#employer_orgs) | Employer | system | yes | S1 | T-965 | until the organisation or the employer user is removed |
| [`employer_memberships`](#employer_memberships) | Employer | system | yes | S1 | T-965 | until the organisation or the employer user is removed |
| [`employer_invitations`](#employer_invitations) | Employer | system | yes | S2 | T-965 | 7 days pending, then kept with the organisation |
| [`employer_audit_events`](#employer_audit_events) | Employer | system | yes | S1 | T-965 | 3 years |
| [`shared_test_copies`](#shared_test_copies) | Employer | system | yes | S1 | T-965 | none (no rows outside tests) |
| [`employer_jobs`](#employer_jobs) | Employer | system | yes | S1 | T-968 | with the organisation; removed with it, by hand |
| [`employer_form_drafts`](#employer_form_drafts) | Employer | system | yes | S1 | T-968 | with the organisation; removed with it, by hand |
| [`employer_form_versions`](#employer_form_versions) | Employer | system | yes | S1 | T-968 | while the job is kept, and while any application points at it |
| [`employer_self_id_tallies`](#employer_self_id_tallies) | Employer | system | yes | S1 | T-968 | with the job; a candidate's deletion takes their answers back out (T-969) |
| [`employer_self_id_snapshots`](#employer_self_id_snapshots) | Employer | system | yes | S1 | T-968 | with the job |
| [`job_roles`](#job_roles) | Discovery | global | no | S0 | T-961 | kept; a merged role stays and points at its survivor |
| [`job_role_events`](#job_role_events) | Discovery | global | no | S1 | T-961 | kept as long as the role |
| [`send_routes`](#send_routes) | Platform | system | yes | S1 | T-959 | kept |
| [`send_pilot_owner`](#send_pilot_owner) | Platform | system | yes | S1 | T-959 | kept |
| [`send_pilot_census`](#send_pilot_census) | Platform | system | yes | S1 | T-959 | kept |
| [`send_pilot_runs`](#send_pilot_runs) | Platform | system | yes | S1 | T-959 | kept |
| [`send_pilot_run_measures`](#send_pilot_run_measures) | Platform | system | yes | S1 | T-759 | kept |
| [`send_pilot_reviews`](#send_pilot_reviews) | Platform | system | yes | S1 | T-959 | kept |
| [`deploy_state`](#deploy_state) | Platform | system | yes | S0 | T-959 | kept |
| [`send_route_health`](#send_route_health) | Platform | system | yes | S1 | T-959 | kept |
| [`auto_runner_slots`](#auto_runner_slots) | Platform | system | yes | S1 | T-759 | kept |
| [`employer_domain_claims`](#employer_domain_claims) | Employer | system | yes | S2 | T-966 | until the organisation is removed |
| [`employer_verification_disputes`](#employer_verification_disputes) | Employer | system | yes | S1 | T-966 | until the organisation is removed |
| [`org_affiliations`](#org_affiliations) | Employer | system | yes | S1 | T-836 | until the organisation is removed |
| [`company_page_requests`](#company_page_requests) | Discovery | user | yes | S1 | T-951 | 30 days after it was checked; with the account |
| [`posting_quarantine`](#posting_quarantine) | Discovery | global | no | S0 | T-822 | until the posting reads again, leaves the listing, its board is removed, or 90 days after it was last listed |
| [`job_search`](#job_search) | Discovery | global | no | S0 | T-961 | rebuilt from jobs; deleted when the role closes |
| [`posting_detail_queue`](#posting_detail_queue) | Discovery | global | no | S0 | T-821 | until the detail is read, or its job or board is removed |
| [`employer_answers`](#employer_answers) | Apply engine | user | yes | S2 | T-998 | until the user deletes it or the account (crypto-shred, D-16) |
| [`guest_starts`](#guest_starts) | Start chat | system | yes | S2 | T-863 | 24 hours after the last action |
| [`invites`](#invites) | Identity | system | yes | S2 | T-991 | kept; deleting either account unlinks the pair |
| [`user_boards`](#user_boards) | Discovery | user | yes | S1 | T-894 | with the account |
| [`candidate_visibility`](#candidate_visibility) | Visibility | user | yes | S1 | T-975 | until the user deletes it or the account (crypto-shred, D-16) |
| [`candidate_visibility_blocks`](#candidate_visibility_blocks) | Visibility | user | yes | S1 | T-975 | until the user deletes it or the account (crypto-shred, D-16) |
| [`shared_candidate_cards`](#shared_candidate_cards) | Visibility | system | yes | S1 | T-975 | until withdrawal or expiry (60 days), then deleted |
| [`shared_candidate_card_stats`](#shared_candidate_card_stats) | Visibility | system | yes | S0 | T-975 | overwritten every 15 minutes |
| [`start_roles`](#start_roles) | Discovery | global | no | S0 | T-865 | with its search row; deleted when the role closes |
| [`employer_permissions`](#employer_permissions) | Employer | system | yes | S1 | T-967 | kept as proof after withdrawal, removed with the organisation, by hand |
| [`employer_claimed_jobs`](#employer_claimed_jobs) | Employer | system | yes | S1 | T-967 | kept with the organisation, removed with it, by hand |
| [`employer_link_requests`](#employer_link_requests) | Employer | system | yes | S1 | T-967 | 90 days after it ends, then removed |
| [`mail_addresses`](#mail_addresses) | Inbox | user | yes | S2 | T-1014 | until the user deletes it or the account (crypto-shred, D-16) |
| [`mail_rule_targets`](#mail_rule_targets) | Inbox | user | yes | S2 | T-1014 | until the user deletes it or the account (crypto-shred, D-16) |
| [`mail_address_hashes`](#mail_address_hashes) | Inbox | system | yes | S2 | T-1014 | for good: an address is never given twice |
| [`mail_address_refusals`](#mail_address_refusals) | Inbox | global | no | S0 | T-1014 | with the board |
| [`user_role_marks`](#user_role_marks) | Job search | user | yes | S1 | T-962 | until the user deletes it or the account (crypto-shred, D-16) |
| [`saved_searches`](#saved_searches) | Job search | user | yes | S2 | T-963 | until the user deletes it or the account (crypto-shred, D-16) |
| [`saved_search_alerts`](#saved_search_alerts) | Job search | user | yes | S1 | T-963 | until the user deletes it or the account (crypto-shred, D-16) |
| [`saved_search_boards`](#saved_search_boards) | Job search | system | yes | S1 | T-963 | until the user deletes it or the account (crypto-shred, D-16) |
| [`source_candidates`](#source_candidates) | Discovery | global | no | S0 | T-971 | kept |
| [`source_finder_runs`](#source_finder_runs) | Discovery | global | no | S0 | T-971 | 90 days |
| [`source_finder_reports`](#source_finder_reports) | Discovery | global | no | S0 | T-971 | kept |
| [`start_role_cards`](#start_role_cards) | Discovery | global | no | S0 | T-865 | a view over start_roles and the posting tables: no copy is kept |
| [`fill_switches`](#fill_switches) | Platform | system | yes | S1 | T-754 | kept |
| [`fill_pilot_results`](#fill_pilot_results) | Platform | system | yes | S1 | T-754 | kept |
| [`send_presses`](#send_presses) | Apply engine | user | yes | S1 | T-1011 | until the user deletes it or the account (crypto-shred, D-16) |
| [`public_roles`](#public_roles) | Discovery | global | no | S0 | T-964 | with its role; a closed row goes to gone after 90 days |
| [`public_companies`](#public_companies) | Discovery | global | no | S0 | T-964 | with its roles; removed when it has no public role |
| [`public_takedowns`](#public_takedowns) | Discovery | global | no | S1 | T-964 | kept; lifted rows stay for the record |
| [`public_role_pages`](#public_role_pages) | Discovery | global | no | S0 | T-964 | a view over the public projection tables: no copy is kept |
| [`public_company_pages`](#public_company_pages) | Discovery | global | no | S0 | T-964 | a view over the public projection tables: no copy is kept |
| [`public_company_roles`](#public_company_roles) | Discovery | global | no | S0 | T-964 | a view over the public projection tables: no copy is kept |
| [`step_fill_sessions`](#step_fill_sessions) | Apply engine | user | yes | S1 | T-754 | until the user deletes it or the account (crypto-shred, D-16) |
| [`step_fills`](#step_fills) | Apply engine | user | yes | S1 | T-754 | until the user deletes it or the account (crypto-shred, D-16) |
| [`step_fill_checks`](#step_fill_checks) | Apply engine | user | yes | S1 | T-754 | until the user deletes it or the account (crypto-shred, D-16) |
| [`fill_notices_seen`](#fill_notices_seen) | Apply engine | user | yes | S1 | T-754 | until the user deletes it or the account (crypto-shred, D-16) |
| [`events`](#events) | Events | system | yes | S1 | T-837 | life of the host organisation; removed with it, by hand |
| [`event_orgs`](#event_orgs) | Events | system | yes | S1 | T-837 | with the event |
| [`event_booths`](#event_booths) | Events | system | yes | S1 | T-837 | with the event |
| [`event_booth_jobs`](#event_booth_jobs) | Events | system | yes | S1 | T-837 | with the event |
| [`event_sessions`](#event_sessions) | Events | system | yes | S1 | T-837 | with the event |
| [`event_registrations`](#event_registrations) | Events | user | yes | S1 | T-837 | 12 months after it was made, for the met list |
| [`event_slots`](#event_slots) | Events | system | yes | S1 | T-837 | 90 days after the event ends |
| [`event_bookings`](#event_bookings) | Events | user | yes | S2 | T-837 | 90 days after the event ends |
| [`event_waitlist`](#event_waitlist) | Events | user | yes | S1 | T-837 | 90 days after the event ends |

## 3. Columns by table

### Identity

#### users

Owner **user** · RLS **yes** · item T-101 · retention: until the user deletes it or the account (crypto-shred, D-16)

Contact fields are fill-plan inputs; tailoring prompts use placeholders, not values.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7; also the RLS key (policy id = app.user_id) |
| `workos_user_id` | S2 | N | WorkOS AuthKit user id, external reference (ADR-0006) |
| `email` | S2 | N | login email; also the base of the +jobs address (D-04b) |
| `email_verified_at` | S1 |  |  |
| `display_name` | S2 | N |  |
| `legal_name` | S2 | N | name used on applications; resolved into fill plans, not prompts |
| `phone` | S2 | N |  |
| `wrapped_dek` | S2 | K | user DEK wrapped by the environment KMS key; destroyed on deletion |
| `dek_version` | S1 |  |  |
| `plus_tag` | S1 |  | default 'jobs' (D-04b) |
| `status` | S1 |  | active \| disabled \| pending_deletion |
| `auth_link_pending` | S1 |  | true while an identity link awaits user confirmation (T-103 S4) |
| `deleted_at` | S1 |  |  |
| `last_active_at` | S1 |  | UTC day of the last authenticated request, written at most once a day (T-705) |
| `ai_consent` | S1 |  | granted \| declined \| null (never asked); the gateway refuses user calls unless granted at the current version (T-924) |
| `ai_consent_version` | S1 |  | version of the disclosure the answer was given to (packages/contracts ai-consent.generated.ts) |
| `ai_consent_at` | S1 |  | when the current answer was given; the history is ai_consent.* rows in audit_events |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### user_settings

Owner **user** · RLS **yes** · item T-101 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `timezone` | S1 |  |  |
| `locale` | S1 |  |  |
| `notification_prefs` | S1 |  | jsonb |
| `quiet_hours` | S1 |  |  |
| `default_autonomy` | S1 |  | manual \| one_tap \| auto; auto needs step-up MFA |
| `reply_address` | S1 |  | application \| forwarding: the address forms get for employers' replies (T-1014); null is the plain one |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### onboarding_steps

Owner **user** · RLS **yes** · item T-208 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `step` | S1 |  | closed enum of onboarding steps |
| `outcome` | S1 |  | done \| skipped |
| `completed_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### known_devices

Owner **user** · RLS **yes** · item T-510 · retention: 400 days after last seen

CO-21 new-device sign-in notice (TM-AUT-01, AB-15). No device label, IP or user agent.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `device_hash` | S1 | H | HMAC of the user id and the __Host-ap_device cookie id; never the id itself |
| `first_seen_at` | S1 |  |  |
| `last_seen_at` | S1 |  |  |
| `notified_at` | S1 |  | NULL while a new-device notice is held back by the hourly cap |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### extension_pairings

Owner **user** · RLS **yes** · item T-103 · retention: 90 days after revoke or expiry

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `token_hash` | S2 | H | short-lived, audience 'extension' |
| `refresh_family_id` | S1 |  | refresh-token rotation family; reuse revokes the family |
| `pairing_id` | S1 |  | groups every refresh-token row of one paired device |
| `used_at` | S1 |  | set on rotation; a second presentation is reuse (TM-EXT-03) |
| `device_label` | S2 |  |  |
| `installation_id` | S1 |  | random id of one extension install (T-726); links a user's own re-pairs, grants nothing |
| `audience` | S1 |  | extension \| mobile (T-901) |
| `expires_at` | S1 |  |  |
| `revoked_at` | S1 |  |  |
| `device_public_jwk` | S2 |  | public P-256 JWK of the phone's hardware key (T-901 T2b); a stable device id, so S2; null for the extension |
| `device_key_thumbprint` | S2 |  | RFC 7638 thumbprint of device_public_jwk; keys the DPoP jti replay set |
| `platform` | S1 |  | ios \| android, sent at phone pairing so the device list names the phone (T-931); the OS only. Client-asserted: display label only, never used for authorization, rate limits or push routing |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### consents

Owner **user** · RLS **yes** · item T-210 · retention: life of account + 3 years (legal proof), then deleted

Append-only (new row per change).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `purpose` | S1 |  | tos \| privacy \| gmail \| voice_audio \| llm_processing \| agent_sending \| auto_lane |
| `policy_version` | S1 |  |  |
| `granted` | S1 |  |  |
| `granted_at` | S1 |  |  |
| `revoked_at` | S1 |  |  |
| `source` | S1 |  | onboarding \| settings \| oauth |
| `ip_hash` | S2 | H |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Profiles

#### profiles

Owner **user** · RLS **yes** · item T-202 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `name` | S1 | F |  |
| `is_default` | S1 |  |  |
| `autonomy` | S1 |  | manual \| one_tap \| auto |
| `daily_cap` | S1 |  | bounded by the hard ceiling in T-311 |
| `weekly_cap` | S1 |  |  |
| `fit_threshold` | S1 |  |  |
| `contact_email_override` | S2 | N |  |
| `archived_at` | S1 |  |  |
| `cover_template_approved_at` | S1 |  | set when the user approves the first cover letter written for this profile (T-403) |
| `match_requested_at` | S1 |  | set by an edit that changes match inputs; the fan-out turns it into a run (T-705) |
| `match_enqueued_at` | S1 |  | set by the match fan-out when it enqueues a run (T-705) |
| `last_matched_at` | S1 |  | start time of the last match run (T-705) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### profile_titles

Owner **user** · RLS **yes** · item T-202 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `profile_id` | S1 |  |  |
| `title_id` | S1 |  | FK title_catalog |
| `seniority_level_id` | S1 |  |  |
| `priority` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### profile_preferences

Owner **user** · RLS **yes** · item T-204 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `profile_id` | S1 |  |  |
| `comp_floor` | S2 |  |  |
| `comp_target` | S2 |  |  |
| `comp_currency` | S1 |  |  |
| `comp_basis` | S1 |  | base \| total |
| `locations` | S2 |  | jsonb: places + radius |
| `home_geo` | S2 | N | geocoded point; never leaves the matcher |
| `work_modes` | S1 |  |  |
| `work_types` | S1 |  | permanent \| contract \| internship (T-869) |
| `relocation_ok` | S2 |  |  |
| `career_stage` | S1 |  | student \| recent_graduate \| working \| between_jobs \| changing_field (T-854) |
| `graduation_month` | S2 |  | YYYY-MM the person finishes or finished; kept, exported and deleted with the profile (T-854) |
| `company_sizes` | S1 |  |  |
| `industries` | S1 |  |  |
| `excluded_company_ids` | S1 |  |  |
| `visa_sponsorship_needed` | S2 |  | risky intent; never composed |
| `start_date` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### profile_resume_variants

Owner **user** · RLS **yes** · item T-202 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `profile_id` | S1 |  |  |
| `file_id` | S2 | P | FK files |
| `label` | S1 | F |  |
| `is_primary` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### profile_answer_overrides

Owner **user** · RLS **yes** · item T-202 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `profile_id` | S1 |  |  |
| `intent_id` | S0 |  |  |
| `value` | S2 |  | only for intents whose sensitivity is below S3 |
| `enc_value` | S3 | EN | only for S3 intents; CHECK constraint keeps value NULL then |
| `confirmed_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Experience

#### experience_items

Owner **user** · RLS **yes** · item T-203 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `employer` | S1 | F |  |
| `title` | S1 | F |  |
| `start_date` | S1 |  |  |
| `end_date` | S1 |  |  |
| `location` | S2 |  |  |
| `employment_type` | S1 |  |  |
| `source_file_id` | S2 | P |  |
| `kind` | S1 |  | role \| education \| volunteer |
| `origin` | S1 |  | resume \| user |
| `source_import_id` | S1 |  |  |
| `header_start` | S1 |  | span of the role header in the import text |
| `header_end` | S1 |  |  |
| `match_key` | S1 | F | normalized employer\|title, for re-import matching |
| `start_precision` | S1 |  | year \| month |
| `end_precision` | S1 |  |  |
| `is_current` | S1 |  |  |
| `about_work_hash` | S2 |  | hash of the title and employer the person confirmed to be about their work after the screen was unsure (T-741 D11); never the text |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### experience_facts

Owner **user** · RLS **yes** · item T-203 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `experience_item_id` | S1 |  |  |
| `text` | S1 | F |  |
| `metric_value` | S1 |  |  |
| `metric_unit` | S1 |  |  |
| `tools` | S1 | F |  |
| `source_span` | S1 |  | unused since T-203 (span_start/span_end); contract later |
| `never_use` | S1 |  |  |
| `is_public` | S1 |  | T-605 publishes only facts with is_public |
| `user_verified_at` | S1 |  |  |
| `embedding` | S1 | F | vector; embeddings can leak content, so S1 not S0 |
| `origin` | S1 |  | resume \| user; resume facts must carry a span (CHECK) |
| `source_import_id` | S1 |  |  |
| `span_start` | S1 |  | offsets into the import's normalized text |
| `span_end` | S1 |  |  |
| `text_hash` | S1 |  | sha256 of the normalized fact text, for dedupe |
| `about_work_hash` | S2 |  | hash of the text the person confirmed to be about their work after the screen was unsure (T-741 D11); an edit clears it |
| `user_edited_at` | S1 |  | merges never overwrite an edited fact |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### projects

Owner **user** · RLS **yes** · item T-203 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `name` | S1 | F |  |
| `description` | S1 | F |  |
| `url` | S1 | F |  |
| `fact_ids` | S1 |  |  |
| `is_public` | S1 |  |  |
| `source_import_id` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### skills

Owner **user** · RLS **yes** · item T-203 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `name` | S1 | F |  |
| `level` | S1 |  |  |
| `years` | S1 |  |  |
| `source` | S1 |  |  |
| `source_import_id` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### resume_imports

Owner **user** · RLS **yes** · item T-203 · retention: until the user deletes it or the account (crypto-shred, D-16)

The model sees only a redacted copy (contact details, name line and S3-shaped lines removed). The worker stages the text under a per-import key (ADR-0026 amendment); the API only opens it to show sources during the 24 h review, then it is purged and sources answer expired.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `file_id` | S2 | P | files row with purpose resume; set null if the file is deleted |
| `status` | S1 |  | queued \| extracting \| parsing \| merging \| review \| done \| failed |
| `error_code` | S1 |  | closed enum (docs/design/T-203.md section 3.3); never free text |
| `extractor_version` | S1 |  |  |
| `text_sha256` | S1 |  | of the normalized text; equal hash short-circuits re-parsing |
| `enc_extracted_text` | S2 | EFU | normalized resume text; fact spans index into the decrypted string |
| `text_length` | S1 |  |  |
| `name_check` | S1 |  | match \| mismatch \| not_found (AB-07) |
| `stats` | S1 |  | jsonb counts only |
| `prompt_version` | S1 |  |  |
| `wrapped_key` | S2 | K | per-import staging key wrapped by the import CMK while the text is staged; cleared by the 24 h purge |
| `staged_at` | S1 |  | when the text was staged under the import key; purged 24 h later |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### experience_notes

Owner **user** · RLS **yes** · item T-741 · retention: 24 hours after it was started

One open draft per person. Nothing enters the experience bank before the person confirms; then the lines are written and this row deleted in one transaction. No column says that the screen cut something (T-864 section 5).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `label` | S1 |  | class_project \| part_time_job \| club \| volunteering \| other |
| `status` | S1 |  | reading \| question \| ready \| failed |
| `round` | S1 |  | 1 or 2 by CHECK; a third model call cannot happen |
| `asked` | S1 |  | null \| did \| result: the one question that was asked |
| `error_code` | S1 |  | nothing_found \| read_failed \| over_budget; never free text |
| `enc_text` | S2 | EFU | the words the person typed, after the screen cut what it cut; encrypted under the note's own key |
| `enc_reading` | S2 | EFU | what was read from the words: entry, lines and the question; under the same key |
| `wrapped_key` | S2 | K | the note key wrapped by the import CMK (context purpose experience_note); made by the API, opened by the worker |
| `prompt_version` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### voice_profile

Owner **user** · RLS **yes** · item T-209 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `sample_file_ids` | S1 | P |  |
| `style_features` | S1 | F | jsonb |
| `banned_phrases` | S1 | F |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Answers

#### question_intents

Owner **global** · RLS **no** · item T-205 · retention: versioned; never deleted

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `key` | S0 |  |  |
| `version` | S0 |  |  |
| `label` | S0 |  |  |
| `risk_class` | S0 |  | risky intents only use confirmed answers |
| `sensitivity` | S0 |  | S0..S3: decides value vs enc_value storage and never_llm |
| `answer_type` | S0 |  |  |
| `inheritance_rule` | S0 |  |  |
| `exemplars` | S0 |  | reviewed text only; no user data |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### intent_lexicon

Owner **global** · RLS **no** · item T-205 · retention: versioned

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `intent_id` | S0 |  |  |
| `pattern` | S0 |  | regex built from escaped phrases only |
| `kind` | S0 |  |  |
| `weight` | S0 |  |  |
| `version` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### answers

Owner **user** · RLS **yes** · item T-206 · retention: until the user deletes it or the account (crypto-shred, D-16)

Viewing or changing an S3 answer writes an audit event (T-206).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `intent_id` | S0 |  |  |
| `value` | S2 |  | S1/S2 intents: work authorization, salary, notice period, links |
| `enc_value` | S3 | EN | S3 intents: EEO, veteran, disability, criminal history, DOB, government ID |
| `source` | S1 |  | user \| pack \| composed; risky intents must be user |
| `fact_ids` | S1 |  |  |
| `confirmed_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### field_mapping_confirmations

Owner **user** · RLS **yes** · item T-956 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `question_key` | S0 |  | ats-core questionKey: the question on every ATS |
| `intent_key` | S0 |  | the intent the person confirmed this question asks |
| `confirmed_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### question_answers

Owner **user** · RLS **yes** · item T-956 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `question_key` | S0 |  | ats-core questionKey: the question on every ATS |
| `family` | S0 |  | text \| long_text \| single \| multi \| boolean |
| `value` | S2 | F | the answer to a plain question; never a risky or S3-looking one; never in audit |
| `company_id` | S1 |  | employer it was given for; a long answer is used again only there |
| `reuse_everywhere` | S1 |  | the person chose to use a long answer for every employer |
| `confirmed_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### application_answers

Owner **user** · RLS **yes** · item T-404 · retention: until the user deletes it or the account (crypto-shred, D-16)

S3 values are never stored here; at submit time T-411 copies the resolved values into the encrypted snapshot.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `field_signature` | S0 |  | hash of the form field; unique per application |
| `intent_key` | S0 |  | null for unknown questions |
| `decision` | S1 |  | stored \| derive \| compose_text \| skip_optional \| needs_you |
| `status` | S1 |  | pending \| ready \| needs_you \| superseded |
| `answer_ref` | S1 |  | reference for stored answers (answers:<id>, override:<id>, account:<field>, pack:<id>); never an S3 value |
| `value` | S2 | F | derived or composed text only |
| `fact_ids` | S1 |  | facts a composed or derived answer came from; required when a composed answer is ready |
| `validator_report` | S1 | F | provenance report: issue codes and paths only, never text |
| `prompt_version` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### question_observations

Owner **user** · RLS **yes** · item T-205 · retention: 18 months, then aggregated

Promotion to a global exemplar strips the user link and needs review (AB-16).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `ats` | S0 |  |  |
| `raw_text` | S1 | UF | employer-authored label, linked to the user |
| `normalized_text` | S1 | UF |  |
| `intent_id` | S0 |  |  |
| `confidence` | S1 |  |  |
| `method` | S1 |  | lexicon \| embedding \| model \| user |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Catalog

#### title_catalog

Owner **global** · RLS **no** · item T-201 · retention: versioned

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `title` | S0 |  |  |
| `normalized` | S0 |  |  |
| `onet_code` | S0 |  |  |
| `family_id` | S0 |  |  |
| `synonyms` | S0 |  |  |
| `source` | S0 |  |  |
| `attribution` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### title_families

Owner **global** · RLS **no** · item T-201 · retention: versioned

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `name` | S0 |  |  |
| `track` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### title_family_question_packs

Owner **global** · RLS **no** · item T-207 · retention: versioned

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `family_id` | S0 |  |  |
| `intent_id` | S0 |  |  |
| `prompt_text` | S0 |  |  |
| `help_text` | S0 |  |  |
| `answer_type` | S0 |  |  |
| `position` | S0 |  |  |
| `version` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### seniority_levels

Owner **global** · RLS **no** · item T-201 · retention: versioned

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `key` | S0 |  |  |
| `label` | S0 |  |  |
| `rank` | S0 |  |  |
| `track` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

### Discovery

#### companies

Owner **global** · RLS **no** · item T-304 · retention: kept; retired flag

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `name` | S0 |  |  |
| `normalized_name` | S0 |  |  |
| `domain` | S0 |  |  |
| `size_band` | S0 |  |  |
| `industry` | S0 |  |  |
| `added_by_user_id` | S1 |  | never exposed to other users or in public APIs |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### company_boards

Owner **global** · RLS **no** · item T-304 · retention: kept; retired flag

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `company_id` | S0 |  |  |
| `ats` | S0 |  |  |
| `slug` | S0 |  |  |
| `url` | S0 |  |  |
| `health` | S0 |  |  |
| `last_checked_at` | S0 |  |  |
| `etag` | S0 |  |  |
| `failure_count` | S0 |  |  |
| `retired_at` | S0 |  |  |
| `discovered_via` | S0 |  |  |
| `listing_held_at` | S0 |  | set when a listing would have closed over half the board's jobs |
| `listed_at` | S0 |  | the last complete listing; the last-seen time of every open job on it (T-826) |
| `refresh_interval_s` | S0 |  | adaptive cadence, 1 h to 24 h (T-714) |
| `due_at` | S0 |  |  |
| `claim_previous_interval_s` | S0 |  | the cadence before the first live employer claim on the board; restored when the last claim ends (T-967) |
| `listing_hash` | S0 |  | hash of the last listing (T-714) |
| `last_changed_at` | S0 |  |  |
| `last_modified` | S0 |  | HTTP Last-Modified for If-Modified-Since |
| `detail_refreshed_at` | S0 |  |  |
| `detail_sweep_seq` | S0 |  |  |
| `crawl_lane` | S0 |  | ats_feed, company_site, job_board or source_finding (T-950) |
| `host_key` | S0 |  | the host the board is fetched from, for the shared budget (T-950) |
| `lease_seq` | S0 |  | numbered lease: a write with an older number is refused (T-950) |
| `leased_by` | S0 |  | worker id holding the lease |
| `lease_until` | S0 |  |  |
| `paused_until` | S0 |  | a bot check or robots.txt refusal pauses the board until this time (T-950) |
| `paused_reason` | S0 |  | robots_disallowed, bot_check or terms_withdrawn |
| `pause_count` | S0 |  | consecutive pauses; doubles the next pause, zero after a clean review |
| `confirmed_via` | S0 |  | import, domain_link or staff; null means not confirmed (T-894) |
| `confirm_checked_at` | S0 |  | the weekly domain check |
| `confirm_blocked_at` | S0 |  | set by a staff withdrawal; import and domain_link may not confirm while set |
| `confirm_pending_at` | S0 |  | a staff decision whose jobs the worker has not moved yet |
| `confirm_company_id` | S0 |  | the company a staff confirm names, until the worker applies it |
| `gone_count` | S0 |  | reads in a row that found the board gone (404 or 410); a clean read clears it (T-829) |
| `gone_first_at` | S0 |  | when the first of those reads happened |
| `retired_reason` | S0 |  | gone or errors; null for a board retired before T-829 |
| `retired_by` | S0 |  | health, feed_off or operator; only an operator restore brings an operator retirement back |
| `read_ok_at` | S0 |  | when a listing of this board was last read well; never set by a claim or a probe (T-828) |
| `fail_reason` | S0 |  | reason of the last failed check, a code from the closed list, never text (T-828) |
| `failing_since` | S0 |  | when the current run of failed checks began (T-828) |
| `listed_count` | S0 |  | postings the last full listing named; unchanged by an unchanged answer (T-828) |
| `elsewhere_count` | S0 |  | of those, postings whose job belongs to another active board |
| `listing_complete` | S0 |  | false when the last listing was cut off |
| `move_checked_at` | S0 |  | when the search for an employer that moved ran for this retired board (T-829) |
| `source_key` | S0 |  | the one key of the source, derived from ats, slug and url by a trigger (T-971) |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### board_proposals

Owner **global** · RLS **no** · item T-829 · retention: kept

A proposal only: nothing registers or crawls the board. Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `retired_board_id` | S0 |  |  |
| `company_id` | S0 |  |  |
| `ats` | S0 |  |  |
| `slug` | S0 |  |  |
| `evidence` | S0 |  | same_slug or careers_link |
| `detail` | S0 |  | where the careers link was found; no page content |
| `status` | S0 |  | open, accepted or dismissed |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### crawl_host_holds

Owner **global** · RLS **no** · item T-950 · retention: overwritten; an expired row is ignored

Steers claims only; the shared host budget in Valkey stays the authority for rates.

| Column | Class | Flags | Note |
|---|---|---|---|
| `host_key` | S0 |  | the host claims must skip |
| `until` | S0 |  |  |
| `reason` | S0 |  | budget_paused, hourly_cap, robots_disallowed or bot_check |
| `set_by` | S0 |  | worker id |
| `set_at` | S0 |  |  |

#### crawl_board_events

Owner **global** · RLS **no** · item T-950 · retention: 1 year

Append-only (no UPDATE, DELETE or TRUNCATE). Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `board_id` | S0 |  |  |
| `kind` | S0 |  | paused or resumed |
| `reason` | S0 |  |  |
| `pause_count` | S0 |  |  |
| `paused_until` | S0 |  |  |
| `lease_seq` | S0 |  |  |
| `trace_id` | S0 |  |  |
| `created_at` | S0 |  |  |

#### crawl_board_runs

Owner **global** · RLS **no** · item T-828 · retention: 30 days

Append-only (no UPDATE or TRUNCATE; DELETE only by retention). Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7; the retention job deletes by id |
| `board_id` | S0 |  |  |
| `lease_seq` | S0 |  | a lease number is never used twice for a board, so a run is written once |
| `ats` | S0 |  |  |
| `ended_at` | S0 |  |  |
| `trace_id` | S0 |  |  |
| `outcome` | S0 |  | ok, failed or paused |
| `reason` | S0 |  | a closed-list code, only and always for a failed run |
| `listed` | S0 |  | distinct postings the listing named, with those that could not be read |
| `elsewhere` | S0 |  |  |
| `written` | S0 |  |  |
| `unchanged` | S0 |  |  |
| `quarantined` | S0 |  |  |
| `details_queued` | S0 |  |  |
| `marked_missing` | S0 |  |  |
| `closed` | S0 |  |  |
| `held` | S0 |  |  |
| `complete` | S0 |  | false when the listing was cut off |

#### crawl_latency_hourly

Owner **global** · RLS **no** · item T-828 · retention: 90 days

Counts only. Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `hour` | S0 |  |  |
| `ats` | S0 |  |  |
| `kind` | S0 |  | searchable or closed |
| `within_n` | S0 |  | finished within the threshold |
| `over_n` | S0 |  | finished over it |

#### crawl_measures

Owner **global** · RLS **no** · item T-828 · retention: 400 days

Counts only, never ratios: whoever reads it divides. Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `hour` | S0 |  |  |
| `ats` | S0 |  |  |
| `boards_active` | S0 |  |  |
| `boards_never_read` | S0 |  |  |
| `boards_fresh` | S0 |  |  |
| `boards_paused` | S0 |  |  |
| `boards_failing` | S0 |  |  |
| `boards_cut_off` | S0 |  |  |
| `listed` | S0 |  |  |
| `elsewhere` | S0 |  |  |
| `stored` | S0 |  |  |
| `covered` | S0 |  |  |
| `leftover` | S0 |  |  |
| `jobs_open` | S0 |  |  |
| `jobs_unconfirmed` | S0 |  |  |
| `quarantined` | S0 |  |  |
| `details_waiting` | S0 |  |  |
| `searchable_within` | S0 |  |  |
| `searchable_over` | S0 |  |  |
| `searchable_waiting` | S0 |  |  |
| `closed_within` | S0 |  |  |
| `closed_over` | S0 |  |  |
| `closed_waiting` | S0 |  |  |
| `listed_now_cohort` | S0 |  | postings listed now by boards that also had a complete listing a day ago |
| `listed_then_cohort` | S0 |  | what those same boards listed a day ago (from the ledger) |
| `measured_at` | S0 |  |  |

#### job_sources

Owner **global** · RLS **no** · item T-301 · retention: kept

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `key` | S0 |  |  |
| `name` | S0 |  |  |
| `terms_flags` | S0 |  | attribution, call limits, commercial use |
| `licence_note` | S0 |  |  |
| `enabled` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### jobs

Owner **global** · RLS **no** · item T-306 · retention: closed jobs kept 2 years for analytics; the text of one nobody uses goes 30 days after it closed (T-827)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `source_id` | S0 |  |  |
| `company_id` | S0 |  |  |
| `board_id` | S0 |  |  |
| `external_id` | S0 |  |  |
| `canonical_url` | S0 | U |  |
| `title` | S0 | U |  |
| `title_id` | S0 |  |  |
| `seniority` | S0 |  |  |
| `location` | S0 | U |  |
| `remote_type` | S0 |  |  |
| `comp_min` | S0 |  |  |
| `comp_max` | S0 |  |  |
| `pay_min` | S0 |  | pay range in whole currency units, bigint (T-822); replaces comp_min |
| `pay_max` | S0 |  | replaces comp_max |
| `comp_currency` | S0 |  |  |
| `description_text` | S0 | U | prompt-injection carrier |
| `posted_at` | S0 |  |  |
| `first_seen_at` | S0 |  |  |
| `last_seen_at` | S0 |  |  |
| `closed_at` | S0 |  |  |
| `closed_reason` | S0 |  | board_gone when the board was retired; null when its listing closed it (T-829) |
| `missing_count` | S0 |  | consecutive complete listings without the job |
| `first_missing_at` | S0 |  |  |
| `content_hash` | S0 |  |  |
| `version` | S0 |  |  |
| `terms_flags` | S0 |  |  |
| `ghost_score` | S0 |  |  |
| `dedupe_fingerprint` | S0 |  |  |
| `form_schema_id` | S0 |  |  |
| `normalized_title` | S0 | U | derived from the posting title |
| `title_match_score` | S0 |  |  |
| `seniority_source` | S0 |  |  |
| `comp_period` | S0 |  |  |
| `comp_source` | S0 |  |  |
| `employment_type` | S0 |  | full_time, part_time, contract, internship or temporary, as stated or read from the title (T-830) |
| `employment_type_source` | S0 |  | ats when the hiring system states the type, title when its words were read (T-830) |
| `early_career_kind` | S0 |  | internship, co_op, graduate_program or entry_level, as the rules read the posting (T-854) |
| `early_career_asked_too_much` | S0 |  | an entry level posting that asks for three years or more (T-854) |
| `pay_orig_min` | S0 |  | the pay figure as the posting wrote it, per its period (T-830) |
| `pay_orig_max` | S0 |  | the pay figure as the posting wrote it, per its period (T-830) |
| `description_hash` | S0 |  |  |
| `enrich_status` | S0 |  |  |
| `enrich_attempts` | S0 |  |  |
| `enriched_hash` | S0 |  |  |
| `enriched_at` | S0 |  |  |
| `enrich_claimed_at` | S0 |  |  |
| `embed_claimed_at` | S0 |  | lease while the text is at the embedding provider (T-824) |
| `enrich_level` | S0 |  |  |
| `enrich_batch_id` | S0 |  |  |
| `duplicate_of` | S0 |  | canonical job this posting repeats (T-307) |
| `repost_count` | S0 |  |  |
| `role_id` | S0 |  | the role (copy group) this posting belongs to (T-961) |
| `source_tier` | S0 |  | employer_posted, employer_claimed, company_site or job_board; derived, never typed in (T-961) |
| `content_changed_at` | S0 |  | when the posting text or facts last changed; a crawl touch never moves it (T-961) |
| `ghost_reasons` | S0 |  | named ghost-risk signals, closed list in apps/workers/src/dedupe/ghost.ts |
| `listing_hash` | S0 |  | hash of the list entry behind the stored detail (T-714) |
| `scam_scored_hash` | S0 |  | content hash the scam score was last computed for (CO-16 part 2) |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### job_locations

Owner **global** · RLS **no** · item T-306 · retention: with the job

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `job_id` | S0 |  |  |
| `raw` | S0 | U |  |
| `city` | S0 |  |  |
| `region` | S0 |  |  |
| `country` | S0 |  |  |
| `geo_place_id` | S0 |  |  |
| `lat` | S0 |  |  |
| `lon` | S0 |  |  |
| `kind` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### geo_places

Owner **global** · RLS **no** · item T-306 · retention: versioned; GeoNames cities15000 (CC BY 4.0)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `name` | S0 |  |  |
| `ascii_name` | S0 |  |  |
| `region` | S0 |  |  |
| `country` | S0 |  |  |
| `lat` | S0 |  |  |
| `lon` | S0 |  |  |
| `population` | S0 |  |  |
| `alt_names` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### job_enrichments

Owner **global** · RLS **no** · item T-306 · retention: unreferenced rows deleted after 90 days (T-827)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `content_hash` | S0 |  |  |
| `enrichment_version` | S0 |  |  |
| `requirements` | S0 | U | model output derived from untrusted posting text |
| `knockouts` | S0 | U | model output derived from untrusted posting text |
| `model_seniority` | S0 |  |  |
| `prompt_versions` | S0 |  |  |
| `cost_usd_micros` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### job_raw

Owner **global** · RLS **no** · item T-301 · retention: 90 days

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `job_id` | S0 |  |  |
| `payload_sha256` | S0 |  |  |
| `object_key` | S0 | PU |  |
| `fetched_at` | S0 |  |  |
| `http_status` | S0 |  |  |
| `etag` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### job_requirements

Owner **global** · RLS **no** · item T-306 · retention: with the job

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `job_id` | S0 |  |  |
| `kind` | S0 |  |  |
| `text` | S0 | U |  |
| `importance` | S0 |  |  |
| `route` | S0 |  |  |
| `prompt_version` | S0 |  |  |
| `required` | S0 |  |  |
| `years` | S0 |  |  |
| `content_hash` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### job_knockouts

Owner **global** · RLS **no** · item T-306 · retention: with the job

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `job_id` | S0 |  |  |
| `kind` | S0 |  | citizenship \| clearance \| licence \| on_site \| no_sponsorship \| other |
| `text` | S0 | U |  |
| `confidence` | S0 |  |  |
| `quote_start` | S0 |  |  |
| `quote_end` | S0 |  |  |
| `detail` | S0 | U |  |
| `content_hash` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### job_embeddings

Owner **global** · RLS **no** · item T-308 · retention: with the job

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `job_id` | S0 |  |  |
| `model` | S0 |  |  |
| `vector` | S0 |  |  |
| `half` | S0 |  | the vector at half precision, filled by the database (T-886) |
| `content_hash` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### saved_links

Owner **user** · RLS **yes** · item T-408 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `url` | S1 | UF | saved from any site; resolved without fetching LinkedIn (D-11) |
| `title` | S1 | UF |  |
| `resolved_job_id` | S0 |  |  |
| `resolution_status` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Matching

#### matches

Owner **user** · RLS **yes** · item T-309 · retention: until job closes + 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `profile_id` | S1 |  |  |
| `job_id` | S0 |  |  |
| `score` | S1 |  |  |
| `components` | S1 |  | jsonb |
| `explanation` | S1 | F |  |
| `lane` | S1 |  |  |
| `lane_reasons` | S1 |  |  |
| `policy_version` | S1 |  |  |
| `weights_version` | S1 |  |  |
| `status` | S1 |  |  |
| `skip_reason` | S1 | F |  |
| `saved_at` | S1 |  |  |
| `skipped_at` | S1 |  |  |
| `rerank_key` | S1 | F | hash of what the stored model answer was about (T-979 D1); never logged or exported |
| `rerank_tries` | S1 |  | tries for this key that brought no answer (T-979 D5) |
| `rerank_tried_at` | S1 |  | when the last try was, on the database clock |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### posting_reports

Owner **user** · RLS **yes** · item T-301 · retention: with the job

CO-16 part 1 user report of a posting (TM-DSC-02); one per user per job.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `job_id` | S0 |  |  |
| `reason` | S1 |  | closed list: scam \| fake_company \| asks_for_payment \| other |
| `note` | S1 | F | the user's own words, at most 500 characters |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### posting_report_flags

Owner **global** · RLS **no** · item T-301 · retention: with the job

CO-16 part 1 counter; holds no user id.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `job_id` | S0 |  |  |
| `report_count` | S0 |  | distinct users who reported it, kept by a trigger |
| `established_count` | S0 |  | how many of those reporters were established accounts (CO-26), kept by the same trigger |
| `flagged_at` | S0 |  | set when the third ESTABLISHED account reports; queues human review, never deletes |
| `auto_signals` | S0 |  | closed scam signal codes from the automatic score, never posting text (CO-16 part 2) |
| `auto_flagged_at` | S0 |  | set when the automatic score flags the posting; the feed hides it until cleared |
| `auto_cleared_at` | S0 |  | set when a reviewer clears the automatic flag; the same content is not flagged again |
| `auto_content_hash` | S0 |  | the posting content hash that was flagged |
| `auto_cleared_by` | S1 |  | staff member who cleared the automatic flag (support_clear_posting_flag); meaningful only while auto_cleared_at is set |
| `auto_cleared_ref` | S1 |  | support ticket reference of that clear |
| `auto_cleared_reason` | S1 |  | closed-list reason code of that clear |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

### Applying

#### applications

Owner **user** · RLS **yes** · item T-107 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `profile_id` | S1 |  |  |
| `job_id` | S0 |  |  |
| `match_id` | S1 |  |  |
| `state` | S1 |  | written only by core/state-machine (DB trigger) |
| `state_changed_at` | S1 |  |  |
| `lane` | S1 |  |  |
| `ats` | S0 |  |  |
| `external_application_id` | S1 |  |  |
| `submitted_at` | S1 |  |  |
| `idempotency_key` | S1 |  |  |
| `approval_inputs` | S1 | H | SHA-256 over the ids and update times of the rows an approval covers (T-708) |
| `send_after` | S1 |  | earliest time an Auto application may be sent after a daily-limit deferral; set only by the state machine, never earlier (T-956) |
| `placement_reasons` | S1 |  | the lane policy's reason codes for where the application was last placed; a closed list, no text the person wrote (T-956) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### application_events

Owner **user** · RLS **yes** · item T-107 · retention: until the user deletes it or the account (crypto-shred, D-16)

Append-only: UPDATE and DELETE rejected by trigger (T-101); removed only by account deletion.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `from_state` | S1 |  |  |
| `to_state` | S1 |  |  |
| `event` | S1 |  |  |
| `actor` | S1 |  | user \| system \| worker:<name> \| agent:<name> |
| `reason` | S1 | F |  |
| `trace_id` | S1 |  |  |
| `client_key` | S1 |  | random UUID the browser sends with approve, skip and revise (T-708); unique per application |
| `approval_id` | S1 |  | the send approval that covered this send; set only on start_submit for a covered send (T-955) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### send_approvals

Owner **user** · RLS **yes** · item T-955 · retention: with the account; the history is send_approval.* rows in audit_events

T-955: no delete grant, withdrawal is an update. Never holds answers or text; audit carries names and counts only.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  | RLS key, unique: one current approval per user |
| `approval_id` | S1 |  | new on each grant and widening; stored on the send it authorises |
| `status` | S1 |  | active \| withdrawn |
| `text_version` | S0 |  | version of the approval text the person accepted (packages/contracts send-approval.generated.ts) |
| `daily_limit` | S1 |  | 1..20 applications a day across all profiles |
| `min_fit` | S1 |  | 0..100 minimum fit |
| `excluded_company_ids` | S1 |  | company ids never to send to; each checked to exist by the route |
| `answer_groups` | S1 |  | closed enum: contact, history, eligibility, self_id, consents |
| `granted_at` | S1 |  |  |
| `changed_at` | S1 |  |  |
| `withdrawn_at` | S1 |  |  |
| `granted_client` | S0 |  | web \| ios \| android |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### send_approval_profiles

Owner **user** · RLS **yes** · item T-955 · retention: with the approval

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  | RLS key; FK to send_approvals and, with profile_id, to profiles(id, user_id) |
| `profile_id` | S1 |  | a profile the approval covers |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### artifacts

Owner **user** · RLS **yes** · item T-411 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `kind` | S1 |  | resume \| cover_letter |
| `file_id` | S2 | P |  |
| `content_sha256` | S1 |  |  |
| `fact_ids` | S1 |  |  |
| `prompt_version` | S1 |  |  |
| `validator_report` | S1 | F |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### application_drafts

Owner **user** · RLS **yes** · item T-412 · retention: until the user deletes it or the account (crypto-shred, D-16)

Written only after the provenance validator passed; edits from the review screen re-run it before saving.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `resume` | S2 | F | tailored resume document: roles and lines, each with the fact ids behind it |
| `cover_letter` | S2 | F | cover letter text and fact ids, null until one is drafted |
| `field_labels` | S1 | UF | form field signature to the employer's label, so the review screen can name each answer |
| `prompt_version` | S1 |  |  |
| `version` | S1 |  | draft version an approval names; each edit increments it (T-708) |
| `edited_at` | S1 |  | time of the last review-screen edit (T-708) |
| `last_client_key` | S1 |  | client key of the last edit, so a repeated edit is a no-op (T-708) |
| `cited_fact_ids` | S1 |  | experience fact ids the resume and letter cite; part of an approval's input fingerprint (T-704) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### application_snapshots

Owner **user** · RLS **yes** · item T-411 · retention: until the user deletes it or the account (crypto-shred, D-16)

Immutable: no UPDATE (trigger).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `resume_artifact_id` | S1 |  |  |
| `cover_artifact_id` | S1 |  |  |
| `form_schema_id` | S0 |  |  |
| `enc_answers` | S3 | EN | exact answers submitted, including self-ID; JSON encrypted with the DEK |
| `answers_digest` | S1 |  | SHA-256 of the canonical plaintext; proves immutability |
| `submitted_at` | S1 |  |  |
| `attempt` | S1 |  | 1 + undone observed submits; the undone attempt stays as history (T-510 CO-12) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### form_schemas

Owner **global** · RLS **no** · item T-405 · retention: versioned

DOM-sourced schemas come from the user's browser; strip any prefilled values before upload (TM-EXT-05).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `ats` | S0 |  |  |
| `signature` | S0 |  |  |
| `schema` | S0 | U | labels and options only; never user values |
| `source` | S0 |  | api \| dom |
| `version` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### field_mappings

Owner **global** · RLS **no** · item T-405 · retention: versioned

Shared cache: a mapping is trusted at >= 0.95 only after review or k distinct confirmations (AB-16).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `signature` | S0 |  |  |
| `intent_id` | S0 |  |  |
| `value_rule` | S0 |  | rule, never a user value |
| `confidence` | S0 |  |  |
| `method` | S0 |  |  |
| `evidence_count` | S0 |  | distinct users who confirmed |
| `reviewed_at` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### needs_you_items

Owner **user** · RLS **yes** · item T-410 · retention: resolved items kept 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `kind` | S1 |  |  |
| `reason` | S1 | F |  |
| `question_text` | S1 | UF |  |
| `context` | S1 | UF |  |
| `suggested_answer` | S2 | F | never offered for S3 or risky intents |
| `suggested_fact_ids` | S1 |  |  |
| `resolution` | S2 | F |  |
| `resolved_at` | S1 |  |  |
| `field_signature` | S0 |  | set on field items: the form field the item asks about |
| `intent_key` | S0 |  |  |
| `workflow_id` | S1 |  | set on application items: the durable workflow waiting on it |
| `resolution_kind` | S1 |  | answered_saved \| answered_once \| done \| withdrawn |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### attempt_traces

Owner **user** · RLS **yes** · item T-405 · retention: 30 days (D-16), S3 lifecycle rule

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `runtime` | S1 |  | extension \| runner |
| `trace_file_id` | S3 | P | screenshots/DOM of a filled form; self-ID fields masked at capture, object encrypted with the DEK |
| `outcome` | S1 |  |  |
| `challenge_detected` | S1 |  |  |
| `started_at` | S1 |  |  |
| `ended_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### auto_attempts

Owner **user** · RLS **yes** · item T-409 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `token_hash` | S2 |  | sha256 of a 256-bit one-time token; the token is never stored and expires in 15 minutes |
| `target_host` | S0 |  | the one ATS host the runner may reach |
| `state` | S1 |  | issued \| bundle_served \| permit_issued \| submit_intent \| settled \| expired |
| `submit_intent_at` | S1 |  | set when the click gate passed; after it the attempt is never retried |
| `task_arn` | S0 |  | the runner task, for the stop event |
| `result` | S1 |  | closed shape: outcome, challenge kind, counts; no field values |
| `expires_at` | S1 |  |  |
| `settled_at` | S1 |  |  |
| `channel` | S1 |  | runner \| extension (T-957); immutable |
| `pairing_id` | S1 |  | the paired browser of an extension attempt; immutable |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### send_permits

Owner **user** · RLS **yes** · item T-957 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `attempt_id` | S1 |  |  |
| `pairing_id` | S1 |  | the paired browser the permit was given to |
| `permit_hash` | S2 |  | sha256 of 32 random bytes; the permit is never stored, lasts 60 seconds and works once |
| `target_host` | S0 |  | the one host the click may happen on |
| `path_prefix` | S1 |  | the posting's apply path on that host |
| `env` | S0 |  | the deployment that issued it |
| `check_class` | S0 |  | none \| passive: the bot check the server saw at the permit |
| `state` | S1 |  | issued \| used \| revoked \| expired |
| `expires_at` | S1 |  |  |
| `used_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Inbox

#### gmail_connections

Owner **user** · RLS **yes** · item T-504 · retention: purged on disconnect

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `google_sub` | S2 | N |  |
| `email` | S2 | N |  |
| `enc_refresh_token` | S2 | KN | dedicated KMS key; only the gmail worker role can decrypt |
| `enc_access_token` | S2 | KN |  |
| `scopes` | S1 |  |  |
| `history_id` | S1 |  | unused; superseded by history_cursor |
| `history_cursor` | S1 |  | Gmail history id (decimal string) of the last synced change |
| `last_sync_at` | S1 |  |  |
| `last_push_at` | S1 |  |  |
| `watch_expires_at` | S1 |  |  |
| `mode` | S1 |  | dry_run \| active |
| `status` | S1 |  |  |
| `revoked_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### gmail_connect_ledger

Owner **global** · RLS **no** · item T-1018 · retention: kept for the life of the Google project

Counts everyone who ever connected, because Google's limit is for the whole life of the project. Kept after a disconnect or an account deletion on purpose; no user can be named from it.

| Column | Class | Flags | Note |
|---|---|---|---|
| `connection_id` | S0 |  | id of a connection ever made; no user id, no address |
| `connected_at` | S0 |  |  |

#### email_rules

Owner **user** · RLS **yes** · item T-501 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `kind` | S1 |  |  |
| `query` | S2 |  | contains the user's plus address |
| `label` | S1 |  |  |
| `action` | S1 |  |  |
| `version` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### email_events

Owner **user** · RLS **yes** · item T-504 · retention: 18 months

No bodies or subjects stored (D-16). Verification-code mail is categorised and never actioned.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `gmail_message_id` | S2 |  |  |
| `gmail_thread_id` | S2 |  |  |
| `sender_domain` | S1 |  |  |
| `sender_address` | S2 | N |  |
| `subject_hash` | S2 | H |  |
| `category` | S1 |  |  |
| `confidence` | S1 |  |  |
| `method` | S1 |  | rule \| model |
| `action_taken` | S1 |  |  |
| `linked_application_id` | S1 |  |  |
| `received_at` | S1 |  |  |
| `dry_run` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### undo_log

Owner **user** · RLS **yes** · item T-504 · retention: 30 days

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `email_event_id` | S1 |  |  |
| `action` | S1 |  |  |
| `labels_before` | S1 |  |  |
| `labels_after` | S1 |  |  |
| `undone_at` | S1 |  |  |
| `expires_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Insights

#### outcome_facts

Owner **user** · RLS **yes** · item T-507 · retention: until the user deletes it or the account (crypto-shred, D-16)

Cross-user aggregates (if ever) need k-anonymity >= 20 and an ADR.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `profile_id` | S1 |  |  |
| `lane` | S1 |  |  |
| `title_family_id` | S0 |  |  |
| `fit_band` | S1 |  |  |
| `source` | S1 |  |  |
| `posting_age_days` | S1 |  |  |
| `resume_variant_id` | S1 |  |  |
| `cover_letter` | S1 |  |  |
| `response` | S1 |  |  |
| `time_to_response_h` | S1 |  |  |
| `stage_reached` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### recommendations

Owner **user** · RLS **yes** · item T-507 · retention: 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `rule_key` | S1 |  |  |
| `payload` | S1 |  |  |
| `stats_payload` | S1 |  |  |
| `narrative` | S1 | F |  |
| `status` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Coach/agents

#### interview_items

Owner **user** · RLS **yes** · item T-506 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `email_event_id` | S1 |  |  |
| `scheduling_url` | S2 | U | extracted link; opened by the user, never fetched by us |
| `deadline_at` | S1 |  | reply-by time from the email |
| `status` | S1 |  |  |
| `scheduled_at` | S1 |  |  |
| `thank_you_sent_at` | S1 |  |  |
| `provider` | S0 |  |  |
| `sender_verified` | S1 |  |  |
| `cancelled_at` | S1 |  | the organizer cancelled the invitation (T-847) |
| `kind` | S1 |  | kind of interview: suggested from the invitation, or chosen (T-845) |
| `kind_source` | S1 |  | suggested or chosen |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### interview_invitations

Owner **user** · RLS **yes** · item T-847 · retention: 18 months

Invitation content follows the email data's retention (T-847 AC 5).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `interview_item_id` | S1 |  |  |
| `ical_uid` | S2 |  | the calendar's id for the event; a later invitation for it replaces this row |
| `sequence` | S1 |  |  |
| `ends_at` | S1 |  |  |
| `time_zone` | S1 |  | IANA zone the invitation was written in |
| `location` | S2 |  | place from the invitation; dropped when the sender was not authenticated and it held a link |
| `meeting_url` | S2 | U | https link on a known video host; opened by the person, never fetched by us |
| `format` | S1 |  |  |
| `interviewers` | S2 |  | names only, at most five, never addresses |
| `organizer_hash` | S1 |  | salt and HMAC-SHA256 of the ORGANIZER address; the address is never stored; a later invitation may move or cancel only if it matches |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### intro_versions

Owner **user** · RLS **yes** · item T-846 · retention: until the user deletes it or the account (crypto-shred, D-16)

Free text may contain special-category details the user chose to write; excluded from analytics.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `kind` | S1 |  |  |
| `profile_key` | S1 | F | the person's own label for a set of answers |
| `pieces` | S1 | F | answer pieces: text, cited fact ids, or the person's own words |
| `spoken_text` | S1 | F |  |
| `seconds` | S1 |  | spoken length at 150 words a minute |
| `fact_ids` | S1 |  |  |
| `edited` | S1 |  | the person's own text: never sent to a model |
| `prompt_version` | S0 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### intro_requests

Owner **user** · RLS **yes** · item T-846 · retention: 30 days

Free text the person chose to write; excluded from analytics.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `kind` | S1 |  |  |
| `profile_key` | S1 | F | the person's own label for a set of answers |
| `job_id` | S0 |  | the posting the answer is for, or null |
| `own_words` | S2 | F | what the person typed for this answer; emptied when the worker finishes |
| `status` | S1 |  |  |
| `refusal` | S1 |  | a fixed reason code, never text |
| `version_id` | S1 |  | the saved version the request produced |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### prep_packs

Owner **user** · RLS **yes** · item T-601 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `questions` | S1 | F | selected questions, story map, gaps and asks |
| `company_brief` | S1 | F | unused since T-601 part 3; dropped by a later contract step |
| `sources` | S0 | U | brief sources: posting and company ids, URLs, titles |
| `fact_ids` | S1 |  |  |
| `interview_item_id` | S1 |  |  |
| `stage` | S1 |  |  |
| `status` | S1 |  |  |
| `brief_status` | S1 |  |  |
| `brief` | S1 | F | company brief claims, each with source ids (T-601 AC 2) |
| `prompt_versions` | S0 |  |  |
| `pack_version` | S0 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### story_bank

Owner **user** · RLS **yes** · item T-601 · retention: until the user deletes it or the account (crypto-shred, D-16)

Free text may contain special-category details the user chose to write; excluded from analytics.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `title` | S1 | F |  |
| `situation` | S1 | F |  |
| `task` | S1 | F |  |
| `action` | S1 | F |  |
| `result` | S1 | F |  |
| `fact_ids` | S1 |  | never empty (story_bank_cites_facts_ck, T-601 AC 1) |
| `question_ids` | S1 |  |  |
| `item_id` | S1 |  |  |
| `story_key` | S0 |  | sha256 of item id and sorted fact ids |
| `competencies` | S1 |  |  |
| `edited_at` | S1 |  |  |
| `hidden_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### practice_sessions

Owner **user** · RLS **yes** · item T-602 · retention: audio 24 h; rest until deleted

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `prep_pack_id` | S1 |  |  |
| `question_id` | S1 |  |  |
| `audio_file_id` | S2 | P | deleted within 24 hours (D-19) |
| `audio_deleted_at` | S1 |  |  |
| `transcript` | S2 | F |  |
| `rubric_scores` | S1 |  |  |
| `feedback` | S1 | F |  |
| `mode` | S1 |  | voice \| text |
| `status` | S1 |  | awaiting_answer \| transcribing \| scoring \| done \| failed |
| `question_key` | S1 |  | pack:<id> \| req:<id> \| common:<id> |
| `question_text` | S1 | F | from our packs and templates only |
| `duration_ms` | S1 |  |  |
| `metrics` | S1 |  | numbers only: speaking time, words, pace, filler counts |
| `judgement` | S2 | F | the model's categories and transcript quotes; the per-user score cache |
| `score_key` | S0 |  | hash of rubric version, prompt version, question and transcript |
| `rubric_version` | S0 |  |  |
| `stt_provider` | S0 |  |  |
| `stt_job_id` | S1 |  | random provider job name; carries no user or session id |
| `failure` | S1 |  | stt_failed \| too_short \| too_long \| no_speech \| score_unavailable |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### practice_schedule

Owner **user** · RLS **yes** · item T-602 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `question_key` | S1 |  |  |
| `box` | S1 |  | Leitner box 1 to 5 |
| `due_at` | S1 |  |  |
| `last_score` | S1 |  |  |
| `last_session_id` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Platform

#### system_checks

Owner **global** · RLS **no** · item T-602 · retention: overwritten by each check

| Column | Class | Flags | Note |
|---|---|---|---|
| `name` | S0 |  | e.g. aws_ai_opt_out |
| `ok` | S0 |  |  |
| `checked_at` | S0 |  |  |
| `detail_code` | S0 |  |  |

### Coach/agents

#### agent_runs

Owner **user** · RLS **yes** · item T-607 · retention: 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `agent_type` | S1 |  |  |
| `status` | S1 |  |  |
| `budget` | S1 |  |  |
| `started_at` | S1 |  |  |
| `ended_at` | S1 |  |  |
| `killed_by` | S1 |  |  |
| `request_key` | S1 |  | the user request's outbox key (agent type, user id, UTC day); one run per key |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### agent_actions

Owner **user** · RLS **yes** · item T-607 · retention: 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `run_id` | S1 |  |  |
| `kind` | S1 |  |  |
| `target` | S2 |  | recipient or destination |
| `draft_id` | S1 |  |  |
| `status` | S1 |  | pending_approval \| approved \| rejected \| executed \| expired |
| `approved_at` | S1 |  |  |
| `approved_session_id` | S1 |  |  |
| `executed_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### outbound_drafts

Owner **user** · RLS **yes** · item T-607 · retention: 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `action_id` | S1 |  |  |
| `channel` | S1 |  |  |
| `recipient_name` | S2 | N |  |
| `recipient_email` | S2 | N |  |
| `subject` | S1 | F |  |
| `body` | S1 | F |  |
| `fact_ids` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### contacts

Owner **user** · RLS **yes** · item T-604 · retention: 1 year after last use; deleted with the user

Data about people who are not users: minimised, never shared across users, no bulk export (AB-14).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `company_id` | S0 |  |  |
| `name` | S2 | N | third-party personal data |
| `role_title` | S1 | F |  |
| `email` | S2 | N | null when the person has no published address |
| `email_hash` | S2 | H |  |
| `job_id` | S0 |  |  |
| `role_bucket` | S1 |  |  |
| `last_used_at` | S1 |  |  |
| `source_url` | S0 |  |  |
| `source` | S1 |  | user \| company_page (GitHub is not a source) |
| `suppressed` | S1 |  | this user's own mark; the global list is read through app_contact_is_suppressed |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### outreach_crawls

Owner **user** · RLS **yes** · item T-604 · retention: 30 days

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `company_id` | S0 |  |  |
| `crawled_at` | S1 |  | a company is not crawled again for this user within 7 days |
| `pages_read` | S1 |  |  |
| `found` | S1 |  | candidate count only; no page text or contact |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### contact_suppressions

Owner **system** · RLS **no** · item T-604 · retention: kept indefinitely (opt-out proof)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `email_hash` | S2 | H | anyone who opted out is never drafted to again, by any user |
| `source` | S0 |  | recipient_link \| recipient_reply \| user_marked \| admin |
| `key_version` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### portfolio_sites

Owner **user** · RLS **yes** · item T-605 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `hostname` | S1 | F |  |
| `theme` | S1 |  |  |
| `published_at` | S1 |  |  |
| `public_fact_ids` | S1 |  |  |
| `export_target` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Platform

#### files

Owner **user** · RLS **yes** · item T-109 · retention: with the owning record

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `purpose` | S1 |  | resume \| writing_sample \| audio \| artifact \| trace \| export |
| `object_key` | S2 | P | users/<user_id>/...; class follows purpose (trace and export are S3) |
| `original_filename` | S2 | U | never used in paths; sanitised in Content-Disposition |
| `mime_sniffed` | S1 |  |  |
| `size_bytes` | S1 |  |  |
| `sha256` | S1 |  |  |
| `scan_status` | S1 |  | pending \| clean \| quarantined |
| `scan_engine_version` | S1 |  |  |
| `scan_requested_at` | S1 |  |  |
| `scan_version_id` | S1 | F | S3 VersionId pinned at complete; opaque, never exposed, no analytics grant |
| `scan_attempts` | S1 |  |  |
| `dek_encrypted` | S1 |  | true for S3 purposes |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### export_jobs

Owner **user** · RLS **yes** · item T-210 · retention: archive 7 days, row 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `status` | S1 |  |  |
| `file_id` | S3 | P | contains decrypted self-ID answers; signed URL 10 min |
| `expires_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### deletion_requests

Owner **system** · RLS **no** · item T-210 · retention: 3 years (proof of deletion)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  | dangling after deletion; no other PII kept |
| `requested_at` | S0 |  |  |
| `scheduled_for` | S0 |  |  |
| `completed_at` | S0 |  |  |
| `status` | S0 |  |  |
| `proof` | S1 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### audit_events

Owner **user** · RLS **yes** · item T-105 · retention: 3 years; user-subject rows deleted with the user except deletion proof

Append-only; users can read their own rows (T-512 transparency); no S2/S3 values in reason.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `actor` | S1 |  |  |
| `action` | S1 |  |  |
| `target_type` | S1 |  |  |
| `target_id` | S1 |  |  |
| `reason` | S1 | F |  |
| `trace_id` | S1 |  |  |
| `ip_hash` | S2 | H |  |
| `session_id` | S1 |  | provider session id of the acting web request (CO-22); NULL for system actors |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### llm_calls

Owner **user** · RLS **yes** · item T-106 · retention: 18 months

No prompt or completion text in prod. user_id NULL for shared job-enrichment calls.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `route` | S1 |  |  |
| `model` | S1 |  |  |
| `effort` | S1 |  |  |
| `input_tokens` | S1 |  |  |
| `output_tokens` | S1 |  |  |
| `cost_usd_micros` | S1 |  |  |
| `prompt_version` | S1 |  |  |
| `cache_hit` | S1 |  |  |
| `outcome` | S1 |  |  |
| `trace_id` | S1 |  |  |
| `transport` | S1 |  | live \| replay \| record \| scripted; scripted only in the system test, always cost 0 |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### job_runs

Owner **system** · RLS **yes** · item T-703 · retention: kept (one row per scheduled job)

Scheduler leases (T-703): written only under system scope job_scheduler; no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `name` | S0 |  | scheduled job name (SCHEDULED_JOBS) |
| `due_at` | S0 |  |  |
| `locked_by` | S0 |  | worker task id |
| `locked_until` | S0 |  |  |
| `lease_id` | S0 |  | fencing token of the current claim |
| `last_started_at` | S0 |  |  |
| `last_ok_at` | S0 |  |  |
| `last_error_code` | S0 |  | error code token of the last failed run; never a message |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### worker_slots

Owner **system** · RLS **no** · item T-702 · retention: kept (a handful of rows per worker role)

Executor slots (T-702): no RLS and no privilege for the worker role; only the app_worker_slot_* SECURITY DEFINER functions under system scope worker_slots touch it. No user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `role` | S0 |  | worker role token (general, privacy) |
| `slot` | S0 |  |  |
| `holder` | S0 |  | worker task id holding the lease |
| `lease_id` | S0 |  | fencing token of the current lease |
| `lease_until` | S0 |  |  |
| `last_seen_at` | S0 |  |  |
| `swept_at` | S0 |  | when a sweep last recovered this slot's workflows |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### llm_spend_days

Owner **system** · RLS **no** · item T-712 · retention: 35 days (pruned by llm_budget_reserve)

Settled model spend per user per UTC day and per route per UTC day (T-712). Written only through the llm_budget_* definer functions.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  | set for a user's daily total; NULL for a route's total |
| `route` | S0 |  | set for a route's daily total; NULL for a user's total |
| `day` | S0 |  |  |
| `spent_micros` | S1 |  | a user's people share (drafts someone waits for); a route's or pot's total |
| `background_micros` | S1 |  | a user's background share (T-980): match scoring, email reading |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### llm_reservations

Owner **system** · RLS **no** · item T-712 · retention: 2 days (pruned by llm_budget_reserve)

Worst-case spend held for one in-flight model call (T-712). Written only through the llm_budget_* definer functions.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  | NULL for shared job-enrichment calls |
| `route` | S0 |  |  |
| `day` | S0 |  |  |
| `worst_micros` | S1 |  |  |
| `actual_micros` | S1 |  |  |
| `state` | S0 |  | open \| settled \| released |
| `expires_at` | S0 |  | an open reservation stops counting after 15 minutes; a batch hold after up to 26 hours |
| `batch` | S0 |  | true for a batch hold (T-713 part 3): shared, at most 2 open per route |
| `share` | S0 |  | people \| background (T-980): whose share of the user's day the hold counts against |
| `pot` | S0 |  | people \| background \| NULL (T-980): the pot it counts against; NULL for an older process's hold |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### llm_batches

Owner **system** · RLS **no** · item T-713 · retention: 30 days

One row per submitted Message Batch of an all-S0 route (T-713 part 3). System scope enrich_batch only; no app grant.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `route` | S0 |  |  |
| `provider_batch_id` | S0 |  | the provider's batch id; no request body is kept |
| `reservation_id` | S0 |  | the budget hold the batch spends |
| `group_id` | S0 |  | batches submitted together for one set of jobs, one per route |
| `item_count` | S0 |  |  |
| `state` | S0 |  | submitted \| collected \| expired |
| `collected_at` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### llm_response_cache

Owner **system** · RLS **no** · item T-712 · retention: 30 days

Response cache shared across processes, for user-less calls only (T-712 AC 2/4).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `cache_key` | S0 |  | shared:<24 hex>; user-scoped answers are never stored here |
| `route` | S0 |  |  |
| `value` | S1 |  | gateway output for shared job-enrichment calls; built from public postings, never S2/S3 |
| `expires_at` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### usage_ledger

Owner **user** · RLS **yes** · item T-508 · retention: 7 years (billing records)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `meter` | S1 |  |  |
| `quantity` | S1 |  |  |
| `period` | S1 |  |  |
| `meter_state` | S1 |  |  |
| `meter_sent_at` | S1 |  |  |
| `source_id` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### subscriptions

Owner **user** · RLS **yes** · item T-508 · retention: 7 years (billing records)

Card data never touches our systems (Stripe Checkout/Elements). Written only by the billing worker (T-508).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `stripe_customer_id` | S2 |  |  |
| `stripe_subscription_id` | S2 |  |  |
| `plan` | S1 |  |  |
| `status` | S1 |  |  |
| `current_period_end` | S1 |  | superseded by period_end (T-508); dropped in a contract step |
| `price_lookup_key` | S1 |  |  |
| `stripe_status` | S1 |  |  |
| `cancel_at_period_end` | S1 |  |  |
| `period_end` | S1 |  |  |
| `blocked_reason` | S1 |  |  |
| `synced_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### entitlements

Owner **user** · RLS **yes** · item T-508 · retention: until the user deletes it or the account (crypto-shred, D-16)

The only plan state the API reads; written only by the billing worker from Stripe state (TM-BIL-02).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `plan_key` | S1 |  |  |
| `catalog_version` | S1 |  |  |
| `daily_cap` | S1 |  |  |
| `weekly_cap` | S1 |  |  |
| `voice_minutes_month` | S1 |  |  |
| `agent_drafts_week` | S1 |  |  |
| `stripe_subscription_id` | S2 |  |  |
| `source` | S1 |  |  |
| `computed_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### billing_customers

Owner **system** · RLS **no** · item T-508 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  |  |
| `stripe_customer_id` | S2 |  | maps a webhook's customer to its user |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### payment_fingerprints

Owner **system** · RLS **no** · item T-508 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  |  |
| `stripe_subscription_id` | S2 |  |  |
| `fingerprint_hmac` | S2 | H | HMAC of Stripe card.fingerprint under K_billing (AB-06) |
| `key_version` | S0 |  |  |
| `active` | S1 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### billing_card_exceptions

Owner **system** · RLS **no** · item T-508 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  |  |
| `fingerprint_hmac` | S2 | H | HMAC of a card support cleared for this account (AB-06 exception) |
| `key_version` | S0 |  |  |
| `ticket_ref` | S1 |  | support ticket reference |
| `granted_by` | S1 |  | staff user id |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### stripe_webhook_events

Owner **system** · RLS **no** · item T-508 · retention: 90 days

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `stripe_event_id` | S1 |  | idempotency key |
| `type` | S0 |  |  |
| `payload_sha256` | S1 |  |  |
| `processed_at` | S0 |  |  |
| `stripe_created` | S0 |  |  |
| `customer_id` | S2 |  |  |
| `attempts` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### feature_flags

Owner **global** · RLS **no** · item T-111 · retention: kept

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `key` | S0 |  |  |
| `description` | S0 |  |  |
| `default_value` | S0 |  |  |
| `rollout` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### feature_flag_overrides

Owner **user** · RLS **yes** · item T-111 · retention: until the user deletes it or the account (crypto-shred, D-16)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `flag_key` | S0 |  |  |
| `value` | S1 |  |  |
| `set_by` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### outbox

Owner **system** · RLS **yes** · item T-107 · retention: 7 days after delivery

RLS on user_id for inserts from request transactions; drained by a system role with audited scope (T-102).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  |  |
| `topic` | S0 |  |  |
| `payload` | S1 |  | ids and enums only; never S2/S3 values (Zod-enforced) |
| `idempotency_key` | S1 |  |  |
| `status` | S0 |  |  |
| `attempts` | S0 |  |  |
| `available_at` | S0 |  |  |
| `last_error_code` | S0 |  | error code token of the last failed delivery (T-711); never a message |
| `lease_id` | S0 |  | fencing token of the current claim (T-711); NULL when unclaimed |
| `trace_id` | S0 |  | W3C trace id of the work that queued the row (T-805); generated from payload.trace; random, about no one |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### dbos_workflow_state

Owner **system** · RLS **no** · item T-107 · retention: 30 days after completion

Represents the DBOS system schema (D-06). Workflow arguments carry ids only, so the engine's own tables never hold S2/S3 data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `workflow_uuid` | S1 |  |  |
| `inputs` | S1 |  | ids only; never S2/S3 values |
| `outputs` | S1 |  |  |
| `status` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### notifications

Owner **user** · RLS **yes** · item T-509 · retention: 90 days

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `channel` | S1 |  |  |
| `kind` | S1 |  |  |
| `payload` | S1 |  | no S2/S3 in push or email bodies |
| `dedupe_key` | S1 |  |  |
| `sent_at` | S1 |  |  |
| `push_sent_to` | S1 |  | push subscription ids that already accepted this notification, so a retry skips them (T-934) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### push_subscriptions

Owner **user** · RLS **yes** · item T-509 · retention: until revoked or expired

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `endpoint` | S2 |  |  |
| `p256dh` | S2 |  |  |
| `enc_auth_secret` | S2 | K |  |
| `provider` | S0 |  | webpush \| apns \| fcm (T-934) |
| `pairing_id` | S1 |  | the phone pairing a native token belongs to (T-934); no FK, the column is not unique |
| `enc_device_token` | S2 | K | APNs or FCM token sealed under the notify key (T-934) |
| `device_token_hash` | S2 | H | keyed hash of the device token: dedupe and the cross-account claim (T-934) |
| `apns_env` | S0 |  | sandbox \| production; apns rows only (T-934) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### email_fingerprints

Owner **user** · RLS **yes** · item T-510 · retention: with the user; a contact row with its profile

CO-24 (AB-06): cross-user reuse is asked only through app_email_fingerprint_elsewhere().

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `kind` | S1 |  | account \| contact |
| `source_id` | S1 |  | profile id for a contact row; null for the account email |
| `canon_hmac` | S2 | H | HMAC-SHA-256 under K_email_fp of the canonical email; the address is never stored |
| `key_version` | S0 |  | K_email_fp version; rows are compared only within one version |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### account_flags

Owner **system** · RLS **no** · item T-510 · retention: with the user

CO-27 (AB-06): reachable only through definer functions behind the app.account_flags gate; a user never reads their own flag. owner=system keeps it out of the user's data export on purpose: an export would reveal that another account shares the mailbox.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `kind` | S1 |  | shared_mailbox |
| `cleared_at` | S1 |  | set when support clears the flag |
| `cleared_by` | S1 |  | support staff id |
| `cleared_ref` | S1 |  | support ticket reference |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### notification_unsubscribe_tokens

Owner **system** · RLS **yes** · item T-717 · retention: with the user (deleted with the account)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  | FK; reached only through the notify_* definer functions |
| `token_hash` | S2 | H | HMAC-SHA-256 under K_notify of the derived token; the token is never stored |
| `generation` | S0 |  | bumped to invalidate the old link (email change) |
| `key_version` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### email_suppressions

Owner **system** · RLS **yes** · item T-717 · retention: kept indefinitely (delivery proof)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `address_hash` | S2 | H | HMAC of the normalised address; the address is never stored or logged |
| `reason` | S0 |  | hard_bounce \| complaint \| soft_bounce_repeat \| staff |
| `source_message_id_hash` | S1 | H | HMAC of the SES message id, for support lookups |
| `key_version` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### email_soft_bounces

Owner **system** · RLS **yes** · item T-717 · retention: 7 days (pruned on write)

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `address_hash` | S2 | H | HMAC of the normalised address |
| `message_hash` | S1 | H | HMAC of the SES message id: one count per message, so a redelivery cannot double-count |
| `key_version` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### staff_users

Owner **system** · RLS **no** · item T-512 · retention: employment + 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `auth_subject` | S2 |  |  |
| `email` | S2 |  |  |
| `role` | S0 |  |  |
| `disabled_at` | S0 |  |  |
| `session_epoch` | S0 |  | raised to end every session of the member |
| `terms_confirmer` | S0 |  | T-953: may confirm what a site's terms allow; only an admin sets it |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### staff_security_keys

Owner **system** · RLS **no** · item T-512 · retention: employment + 1 year

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `staff_user_id` | S0 |  |  |
| `credential_id` | S2 |  |  |
| `public_key` | S2 |  |  |
| `aaguid` | S0 |  |  |
| `sign_count` | S0 |  |  |
| `transports` | S0 |  |  |
| `revoked_at` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### staff_enrolments

Owner **system** · RLS **no** · item T-512 · retention: 30 days after expiry

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `staff_user_id` | S0 |  |  |
| `code_hash` | S2 |  | SHA-256 of a 128-bit random one-time code |
| `issued_by` | S0 |  |  |
| `expires_at` | S0 |  |  |
| `consumed_at` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### staff_audit_events

Owner **system** · RLS **no** · item T-512 · retention: 3 years

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `staff_user_id` | S0 |  |  |
| `action` | S0 |  |  |
| `detail` | S1 |  | closed-list reasons and hashed identifiers only |
| `trace_id` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### submission_terms_confirmations

Owner **system** · RLS **no** · item T-953 · retention: kept (proof of what allowed a send)

T-953 D4. Written only by staff_terms_confirm for a staff member who holds terms_confirmer; no migration, seed or fixture inserts a row. Read by the API and workers only through terms_active_confirmations().

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `system` | S0 |  | hiring system, closed list |
| `employer` | S0 |  | board token or null |
| `entry_hash` | S0 |  | sha256 of the register entry that was confirmed |
| `register_version` | S0 |  |  |
| `capacity` | S0 |  | owner \| counsel |
| `subject` | S0 |  | send \| fill: a fill row never counts for sending (T-754) |
| `confirmed_by` | S0 |  | staff id taken from the staff session, never from a request body |
| `evidence` | S1 |  | a sentence or a counsel memo reference, at most 500 characters; no personal data |
| `withdrawn_at` | S0 |  |  |
| `withdrawn_by` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### terms_page_snapshots

Owner **system** · RLS **no** · item T-953 · retention: newest 12 per page

T-953 D5. The weekly watcher's fetches of public terms pages. No personal data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `url` | S0 |  | a register terms URL |
| `http_status` | S0 |  |  |
| `text_hash` | S0 |  | sha256 of the normalised page text |
| `normalised_text` | S0 |  | public terms text, capped at 256 KB |
| `fetched_at` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### terms_review_tasks

Owner **system** · RLS **no** · item T-953 · retention: kept

T-953 D5. A reason for a person to re-read a terms page. Only staff close one; the watcher never changes an entry or a confirmation.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `url` | S0 |  |  |
| `kind` | S0 |  | changed \| unreachable \| reread_due |
| `entries` | S0 |  | register entries the page belongs to |
| `old_hash` | S0 |  |  |
| `new_hash` | S0 |  |  |
| `opened_at` | S0 |  |  |
| `closed_at` | S0 |  |  |
| `closed_by` | S0 |  | staff id |
| `note` | S1 |  | why the task was closed, at most 500 characters |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### user_audit_salts

Owner **system** · RLS **no** · item T-112 · retention: deleted with the user (cascade)

Pseudonym salt for the audit export (CO-20). RLS opens only for the migrator role inside app_audit_export_*; erased with the account so the locked copy cannot be linked back.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `user_id` | S1 |  | FK users, ON DELETE CASCADE; no end-user policy: only the export definer functions read this table |
| `salt` | S2 | N | random 32 bytes; keys the audit-export pseudonym; no role but the export definer functions can read it |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### audit_export_cursor

Owner **system** · RLS **no** · item T-112 · retention: kept

Position of the audit export per stream (CO-20). No user data; the worker moves it only through app_audit_export_advance.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `stream` | S0 |  | audit \| staff |
| `seq` | S0 |  | fence: advance succeeds only from the expected value |
| `after_created_at` | S0 |  |  |
| `after_id` | S0 |  |  |
| `last_sha256` | S0 |  | hash of the last exported object (the prev_sha256 chain) |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### audit_export_days

Owner **system** · RLS **no** · item T-112 · retention: kept

Exported row counts per day for the daily reconciliation (CO-20).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `stream` | S0 |  |  |
| `day` | S0 |  | UTC day |
| `row_count` | S0 |  | rows exported for the day |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### support_access_grants

Owner **user** · RLS **yes** · item T-512 · retention: 3 years

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `staff_user_id` | S1 |  |  |
| `scope` | S1 |  | never includes S3 tables |
| `scopes` | S1 |  |  |
| `ticket_ref` | S1 |  |  |
| `reason` | S1 | F |  |
| `expires_at` | S1 |  |  |
| `revoked_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Employer

#### employer_users

Owner **system** · RLS **yes** · item T-965 · retention: until the organisation or the employer user is removed

One row per employer person. RLS: own row, and the members of the current organisation.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7; no relation to users.id (a person who is also a candidate has two unrelated rows) |
| `provider_sub` | S2 | N | subject of the separate employer WorkOS AuthKit client (D3) |
| `email` | S2 | N | verified at the provider, case-folded; invitations match on it |
| `display_name` | S2 | N |  |
| `status` | S1 |  | active \| disabled |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_orgs

Owner **system** · RLS **yes** · item T-965 · retention: until the organisation or the employer user is removed

RLS: the current organisation only, through app_current_employer_org().

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `name` | S1 |  | organisation name the employer typed |
| `verification_status` | S1 |  | unverified \| pending \| verified \| rejected; shared reads need verified (D12, T-966) |
| `kind` | S1 |  | employer \| school \| student_org; what the organisation may reach (T-837) |
| `created_by` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_memberships

Owner **system** · RLS **yes** · item T-965 · retention: until the organisation or the employer user is removed

RLS: the current organisation. app_current_employer_org() requires a live row here.

| Column | Class | Flags | Note |
|---|---|---|---|
| `org_id` | S1 |  |  |
| `employer_user_id` | S1 |  |  |
| `role` | S1 |  | owner \| recruiter \| viewer; the last owner cannot be removed |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_invitations

Owner **system** · RLS **yes** · item T-965 · retention: 7 days pending, then kept with the organisation

One pending invitation per organisation and email; accepted only through employer_accept_invitation.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `email` | S2 | N | invited address, case-folded |
| `role` | S1 |  |  |
| `token_hash` | S2 |  | SHA-256 of a 32-byte random token shown once; never readable by the employer role |
| `expires_at` | S1 |  |  |
| `accepted_at` | S1 |  |  |
| `accepted_by` | S1 |  |  |
| `revoked_at` | S1 |  |  |
| `invited_by` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_audit_events

Owner **system** · RLS **yes** · item T-965 · retention: 3 years

Append-only. Written only by the employer definer functions; read by the organisation's members.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `employer_user_id` | S1 |  |  |
| `action` | S1 |  | closed dotted names, e.g. shared.read |
| `subject_kind` | S1 |  |  |
| `subject_id` | S1 |  | id of the subject; never a candidate account id |
| `trace_id` | S0 |  |  |
| `created_at` | S1 |  |  |

#### shared_test_copies

Owner **system** · RLS **yes** · item T-965 · retention: none (no rows outside tests)

Stand-in shared table (D9). No role holds a grant; read only through employer_read_shared. T-969 replaces it.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  |  |
| `org_id` | S1 |  |  |
| `share_state` | S1 |  | shared \| revoked |
| `payload` | S1 | F | stand-in for a candidate-shared copy |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### employer_jobs

Owner **system** · RLS **yes** · item T-968 · retention: with the organisation; removed with it, by hand

RLS: the current organisation; owners and recruiters write; status and the live form only through definers (T-968 D14).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `title` | S1 | U | written by the employer; public once listed |
| `description` | S1 | U | plain text, at most 20,000 characters; public once listed |
| `place_ids` | S0 |  |  |
| `remote_policy` | S0 |  | onsite \| hybrid \| remote |
| `remote_countries` | S0 |  |  |
| `pay_min` | S0 |  |  |
| `pay_max` | S0 |  |  |
| `pay_currency` | S0 |  |  |
| `pay_period` | S0 |  | hour \| month \| year |
| `pay_min_annual` | S0 |  | generated: pay_min at 2,080 hours or 12 months a year |
| `pay_max_annual` | S0 |  | generated: pay_max at 2,080 hours or 12 months a year |
| `closing_at` | S0 |  |  |
| `status` | S1 |  | draft \| checking \| listed \| held \| closed; checking and listed need a pay range |
| `hold_codes` | S1 |  | why the listing checks held the job |
| `live_form_version_id` | S1 |  |  |
| `job_id` | S0 |  | the listed jobs row; no foreign key across the T-965 wall |
| `revision` | S0 |  | bumped on every change to text, places, pay or form |
| `checked_register_version` | S0 |  |  |
| `checked_at` | S0 |  |  |
| `closed_at` | S0 |  |  |
| `closed_hold_codes` | S1 |  | the hold a job had when it was closed; reopening puts it back |
| `check_tried_at` | S0 |  |  |
| `hold_findings` | S1 |  | what the checks matched: codes and question ids, never the words |
| `cleared_codes` | S1 |  | hold codes staff cleared, for one revision |
| `cleared_revision` | S0 |  |  |
| `created_by` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_form_drafts

Owner **system** · RLS **yes** · item T-968 · retention: with the organisation; removed with it, by hand

RLS: the current organisation; owners and recruiters write.

| Column | Class | Flags | Note |
|---|---|---|---|
| `job_id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `draft` | S1 | U | the form being edited, Zod-checked at the API |
| `updated_by` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_form_versions

Owner **system** · RLS **yes** · item T-968 · retention: while the job is kept, and while any application points at it

Append-only (D8). Written only by employer_publish_job; read by the organisation and, for live versions, the listing worker.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `job_id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `n` | S0 |  |  |
| `schema` | S1 | U | the compiled FormSchema (ats autopilot, source native) |
| `self_id_block` | S0 |  | null or a SELF_ID_BLOCKS key |
| `content_hash` | S0 |  |  |
| `certifies` | S0 |  | true when a question certifies the application (T-968 condition 3) |
| `created_by` | S1 |  |  |
| `created_at` | S1 |  |  |

#### employer_self_id_tallies

Owner **system** · RLS **yes** · item T-968 · retention: with the job; a candidate's deletion takes their answers back out (T-969)

Voluntary self-ID kept as per-job tallies only (D7). No role holds a grant; read only through employer_self_id_counts.

| Column | Class | Flags | Note |
|---|---|---|---|
| `job_id` | S1 |  |  |
| `block_version` | S0 |  |  |
| `question` | S0 |  | a SELF_ID_BLOCKS question key |
| `answer_code` | S1 |  | an answer category; no row is about a person |
| `answers` | S1 |  | how many candidates gave this answer; read only after suppression |

#### employer_self_id_snapshots

Owner **system** · RLS **yes** · item T-968 · retention: with the job

What employer_self_id_counts shows. No role holds a grant.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  |  |
| `job_id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `answers_counted` | S1 |  | answers on the fullest question when taken; never shown |
| `cells` | S1 |  | only the cells left after k = 10 and complementary suppression |
| `taken_at` | S1 |  | at most one a week, after at least 10 new answers |

### Discovery

#### job_roles

Owner **global** · RLS **no** · item T-961 · retention: kept; a merged role stays and points at its survivor

One row per copy group: a stable id that survives merges and a change of root (T-961).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `open` | S0 |  | open while a copy in the top tier is open |
| `primary_job_id` | S0 |  | the copy search shows |
| `merged_into` | S0 |  | the surviving role; never a chain |
| `split_from` | S0 |  | the role a copy left |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

#### job_role_events

Owner **global** · RLS **no** · item T-961 · retention: kept as long as the role

History of merges, splits and primary changes (T-961). Append-only.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `role_id` | S0 |  |  |
| `kind` | S0 |  | created \| merged \| split \| primary_changed \| closed \| reopened |
| `other_role_id` | S0 |  |  |
| `other_job_id` | S0 |  |  |
| `reason` | S0 |  | a closed code, never posting text |
| `trace_id` | S1 |  |  |
| `occurred_at` | S0 |  |  |

### Platform

#### send_routes

Owner **system** · RLS **yes** · item T-959 · retention: kept

Who may send automatically per hiring system and route (T-959). Only definer functions read or write it.

| Column | Class | Flags | Note |
|---|---|---|---|
| `ats` | S0 |  |  |
| `route` | S0 |  |  |
| `audience` | S0 |  | nobody \| owner \| everyone |
| `passive_checks` | S0 |  |  |
| `closed_reason` | S0 |  |  |
| `closed_at` | S0 |  | runs and reviews before it do not count toward re-opening |
| `changed_at` | S0 |  |  |
| `changed_by` | S1 |  | support:<staff uuid> or system:send_pilot |
| `trace_id` | S1 |  |  |

#### send_pilot_owner

Owner **system** · RLS **yes** · item T-959 · retention: kept

The pilot owner (T-959). Changing it closes every route open to the owner.

| Column | Class | Flags | Note |
|---|---|---|---|
| `singleton` | S0 |  |  |
| `pilot_user_id` | S1 |  | the one account a pilot runs on |
| `set_at` | S0 |  |  |
| `set_by` | S1 |  |  |

#### send_pilot_census

Owner **system** · RLS **yes** · item T-959 · retention: kept

Census evidence (T-959). Append-only; written only by app_record_pilot_census.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `ats` | S0 |  |  |
| `report_sha256` | S0 |  | hash of the T-958 report file |
| `sample` | S0 |  |  |
| `measured_on` | S0 |  |  |
| `recorded_by` | S1 |  |  |
| `trace_id` | S1 |  |  |
| `recorded_at` | S0 |  |  |

#### send_pilot_runs

Owner **system** · RLS **yes** · item T-959 · retention: kept

Watched pilot runs (T-959): ids and verdicts only, no answers. Append-only.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `ats` | S0 |  |  |
| `route` | S0 |  |  |
| `attempt_id` | S1 |  |  |
| `pilot_user_id` | S1 |  |  |
| `verdict` | S0 |  | ok is computed by the definer, never asserted |
| `check_class` | S0 |  |  |
| `confirmed_on_page` | S0 |  |  |
| `confirmed_by_email` | S0 |  |  |
| `recorded_by` | S1 |  |  |
| `trace_id` | S1 |  |  |
| `recorded_at` | S0 |  |  |

#### send_pilot_run_measures

Owner **system** · RLS **yes** · item T-759 · retention: kept

What a watched runner attempt cost (T-759 AC 8): numbers and closed words only, no person and no answer. Append-only; written only by app_record_pilot_measure.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `ats` | S0 |  |  |
| `route` | S0 |  |  |
| `attempt_id` | S1 |  |  |
| `runner_minutes` | S0 |  | from the attempt's start to its end, computed by the definer |
| `image_bytes` | S0 |  | size of the runner image, given by the operator |
| `check_met` | S0 |  | none \| captcha \| email_code \| login_wall \| other |
| `recorded_by` | S1 |  |  |
| `trace_id` | S1 |  |  |
| `recorded_at` | S0 |  |  |

#### send_pilot_reviews

Owner **system** · RLS **yes** · item T-959 · retention: kept

Watchdog reviews of a route on a commit (T-959). Append-only.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `ats` | S0 |  |  |
| `route` | S0 |  |  |
| `commit_sha` | S0 |  |  |
| `reviewed_on` | S0 |  |  |
| `recorded_by` | S1 |  |  |
| `trace_id` | S1 |  |  |
| `recorded_at` | S0 |  |  |

#### deploy_state

Owner **system** · RLS **yes** · item T-959 · retention: kept

Written only by the migrate task through app_set_deployed_commit.

| Column | Class | Flags | Note |
|---|---|---|---|
| `singleton` | S0 |  |  |
| `commit_sha` | S0 |  | the commit the running services were built from |
| `set_at` | S0 |  |  |

#### send_route_health

Owner **system** · RLS **yes** · item T-959 · retention: kept

Daily send health per system and route (T-959 part 2): aggregate counts only. Append-only.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `ats` | S0 |  |  |
| `route` | S0 |  |  |
| `ran_on` | S0 |  |  |
| `window_start` | S0 |  |  |
| `window_end` | S0 |  |  |
| `n_auto` | S0 |  |  |
| `confirmed_auto` | S0 |  |  |
| `n_hand` | S0 |  |  |
| `confirmed_hand` | S0 |  |  |
| `incident` | S0 |  |  |
| `decision` | S0 |  |  |
| `reason` | S0 |  |  |
| `upper_bound` | S0 |  |  |
| `fit_auto_p25` | S0 |  |  |
| `fit_auto_p50` | S0 |  |  |
| `fit_auto_p75` | S0 |  |  |
| `fit_hand_p25` | S0 |  |  |
| `fit_hand_p50` | S0 |  |  |
| `fit_hand_p75` | S0 |  |  |
| `recorded_by` | S1 |  |  |
| `trace_id` | S1 |  |  |
| `recorded_at` | S0 |  |  |

#### auto_runner_slots

Owner **system** · RLS **yes** · item T-759 · retention: kept

Places for runner attempts at once per hiring system (T-759): 25 seeded rows a system, never inserted or deleted. Worker only.

| Column | Class | Flags | Note |
|---|---|---|---|
| `vendor` | S0 |  |  |
| `slot` | S0 |  |  |
| `attempt_id` | S1 |  | the attempt holding the place, or null |
| `held_until` | S0 |  | the place frees itself at this time |

### Employer

#### employer_domain_claims

Owner **system** · RLS **yes** · item T-966 · retention: until the organisation is removed

One organisation's claim on one domain. A partial unique index allows one verified claim per domain. Written by the verifier role (D7).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `domain` | S1 |  | registrable domain, lower case, A-labels; a company's own domain, not personal data |
| `method` | S1 |  | dns \| file \| school_contact |
| `side` | S1 |  | hiring \| campus, set from the organisation kind by a trigger, never by the caller (T-836) |
| `token_hash` | S2 |  | SHA-256 of a 32-byte random claim token shown once; never readable by the employer role |
| `status` | S1 |  | pending \| review \| verified \| rejected \| disputed \| lapsed \| expired |
| `flags` | S1 |  | free_mail, look_alike, new_domain, no_business_record, already_claimed |
| `evidence` | S1 |  | booleans and outcome codes only; no e-mail address and no DNS response |
| `fail_count` | S1 |  |  |
| `last_checked_at` | S1 |  |  |
| `verified_at` | S1 |  |  |
| `expires_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_verification_disputes

Owner **system** · RLS **yes** · item T-966 · retention: until the organisation is removed

Staff-only. The employer role holds no privilege on it; opened when a second organisation claims a verified domain.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `domain` | S1 |  |  |
| `holder_org_id` | S1 |  |  |
| `claimant_org_id` | S1 |  |  |
| `side` | S1 |  | hiring \| campus (T-836) |
| `status` | S1 |  | open \| resolved |
| `resolved_by` | S1 |  | a staff user id; no foreign key, staff is the system side |
| `reason` | S1 |  | a code from a closed list |
| `resolved_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### org_affiliations

Owner **system** · RLS **yes** · item T-836 · retention: until the organisation is removed

Links a student organisation to the school that vouches for it (T-835 3.2). Written only by the three affiliation definers; either organisation of the pair reads the row.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `student_org_id` | S1 |  |  |
| `school_org_id` | S1 |  | a verified school organisation on Autopilot; null when school_name is used |
| `school_name` | S1 |  | a school that is not on Autopilot, confirmed by staff from its public list; a public name, not personal data |
| `state` | S1 |  | requested \| confirmed \| ended |
| `requested_by` | S1 |  |  |
| `confirmed_by` | S1 |  |  |
| `confirmed_at` | S1 |  |  |
| `ends_at` | S1 |  | 12 months after confirmation, because student officers change |
| `ended_at` | S1 |  |  |
| `end_reason` | S1 |  | a code from a closed list |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Discovery

#### company_page_requests

Owner **user** · RLS **yes** · item T-951 · retention: 30 days after it was checked; with the account

T-951: the board it created is a global company_boards row and stays; a worker writes state, reason and decided_at only.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `company` | S1 |  | company name the user typed |
| `url` | S1 |  | careers page address the user typed; fetched only by a worker, never by the API |
| `state` | S1 |  | pending \| added \| exists \| rejected |
| `reason` | S1 |  | closed list: limit, invalid_url, aggregator, not_a_board, robots, unreachable, no_jobs |
| `decided_at` | S1 |  |  |
| `claimed_at` | S1 |  | when a worker took it; re-claimable after 10 minutes |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### posting_quarantine

Owner **global** · RLS **no** · item T-822 · retention: until the posting reads again, leaves the listing, its board is removed, or 90 days after it was last listed

Postings a board lists but that could not be read. Never holds posting text. Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `board_id` | S0 |  |  |
| `source_id` | S0 |  |  |
| `external_id` | S0 |  | the hiring system's own id of the posting |
| `reason` | S0 |  | entry_unreadable, normalize_failed, record_invalid or no_link |
| `field_path` | S0 |  | a field path of our own schemas; letters, digits, dot, dash, underscore |
| `first_seen_at` | S0 |  |  |
| `last_seen_at` | S0 |  |  |

#### job_search

Owner **global** · RLS **no** · item T-961 · retention: rebuilt from jobs; deleted when the role closes

One row per open role: a read model of public posting text and facts (T-961 D4).

| Column | Class | Flags | Note |
|---|---|---|---|
| `role_id` | S0 |  |  |
| `primary_job_id` | S0 |  |  |
| `company_id` | S0 |  |  |
| `doc` | S0 | U |  |
| `title_id` | S0 |  |  |
| `seniority` | S0 |  |  |
| `remote_type` | S0 |  |  |
| `remote_countries` | S0 |  |  |
| `pay_min_annual` | S0 |  |  |
| `pay_max_annual` | S0 |  |  |
| `pay_currency` | S0 |  |  |
| `place_ids` | S0 |  |  |
| `countries` | S0 |  |  |
| `source_tiers` | S0 |  |  |
| `source_keys` | S0 |  |  |
| `first_listed_at` | S0 |  |  |
| `last_seen_at` | S0 |  |  |
| `sponsorship` | S0 |  |  |
| `ghost_score` | S0 |  |  |
| `content_hash` | S0 |  |  |
| `refreshed_at` | S0 |  |  |
| `indexed_seq` | S0 |  |  |

#### posting_detail_queue

Owner **global** · RLS **no** · item T-821 · retention: until the detail is read, or its job or board is removed

Crawl state: which postings still need their form, pay or text read. Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `job_id` | S0 |  |  |
| `board_id` | S0 |  |  |
| `crawl_lane` | S0 |  | copied from the board |
| `host_key` | S0 |  | copied from the board |
| `detail_ref` | S0 |  | the hiring system's own ids of the posting, at most 1 KB; never posting text |
| `listing_hash` | S0 |  | hash of the list entry the row was queued for |
| `reason` | S0 |  | new, changed or sweep |
| `state` | S0 |  | waiting, given_up or gone |
| `priority` | S0 |  | 0 someone wants it, 1 new, 2 changed, 3 sweep |
| `queued_at` | S0 |  |  |
| `claim_at` | S0 |  |  |
| `unreadable_count` | S0 |  |  |
| `transit_failures` | S0 |  |  |
| `lease_seq` | S0 |  | from the sequence posting_detail_lease_seq |
| `leased_by` | S0 |  | worker id |
| `lease_until` | S0 |  |  |

### Apply engine

#### employer_answers

Owner **user** · RLS **yes** · item T-998 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-998: no row means not asked yet, and an unanswered question is never read as no. A list: two jobs are two rows. Leaves with the account.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `kind` | S1 |  | employer \| none: a named employer, or the one stored state for no employer now |
| `answer` | S1 |  | never \| usual \| left for an employer row; null for none |
| `employer_name` | S2 | FN | as the person typed or confirmed it; never in a log, event or model call |
| `name_key` | S2 | N | the name folded for matching (normalizeCompanyName); never in a log, event or model call |
| `company_id` | S1 |  | the company once known; null for an employer with no company record yet |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Start chat

#### guest_starts

Owner **system** · RLS **yes** · item T-863 · retention: 24 hours after the last action

No user_id: a visitor has no account. Read only by autopilot_guest, one row at a time. Also deleted at once on request, at sign-up, and after a database restore. No free text the visitor typed is stored.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | the guest id; never sent to the browser |
| `enc_state` | S2 | E | StartState (titles, place, level, pay, eligibility), sealed with a key that only the shared key store holds |
| `notice_version` | S0 |  | the notice the visitor saw before the first message (D-31) |
| `resume_notice_version` | S0 |  | the notice at the resume button |
| `file_id` | S1 | P | guests/<guest id>/<file id>, sealed with the same key |
| `last_seen_at` | S0 |  |  |
| `created_at` | S0 |  |  |
| `updated_at` | S0 |  |  |

### Identity

#### invites

Owner **system** · RLS **yes** · item T-991 · retention: kept; deleting either account unlinks the pair

Who invited whom is personal data. The inviter reads their own codes and never who used one.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `code_hash` | S2 | H | keyed hash of the code; the code itself is never stored |
| `created_by` | S1 |  | the inviter; set null when that account is deleted |
| `staff_id` | S1 |  | the operator who made the code, when not a user |
| `created_at` | S1 |  |  |
| `expires_at` | S1 |  |  |
| `used_at` | S1 |  |  |
| `used_by` | S1 |  | set null when that account is deleted; used_at stays, so the code stays used |
| `cancelled_at` | S1 |  |  |

### Discovery

#### user_boards

Owner **user** · RLS **yes** · item T-894 · retention: with the account

T-894 D3: kept apart from company_page_requests, whose rows go 30 days after the decision.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `board_id` | S1 |  | the board the person added; its jobs show only to people with a row while the board is not confirmed |
| `created_at` | S1 |  |  |

### Visibility

#### candidate_visibility

Owner **user** · RLS **yes** · item T-975 · retention: until the user deletes it or the account (crypto-shred, D-16)

Off by default. One row per candidate; the card it points to carries no user id. Analytics never reads who is visible.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `status` | S1 |  | active \| expired \| withdrawn |
| `chosen_facts` | S1 |  | which facts the candidate shares |
| `opted_in_at` | S1 |  |  |
| `expires_at` | S1 |  | 60 days after opt-in or renewal |
| `withdrawn_at` | S1 |  |  |
| `card_id` | S1 |  | the shared card, none while held back |
| `reminders_sent` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### candidate_visibility_blocks

Owner **user** · RLS **yes** · item T-975 · retention: until the user deletes it or the account (crypto-shred, D-16)

Companies whose members never see the candidate. Lowers the risk; it cannot remove it.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `company_id` | S1 |  |  |
| `source` | S1 |  | current_job \| past_job \| added |
| `created_at` | S1 |  |  |

#### shared_candidate_cards

Owner **system** · RLS **yes** · item T-975 · retention: until withdrawal or expiry (60 days), then deleted

No user id. No role holds a grant; written only by app_visibility_write_card, read only by definer functions.

| Column | Class | Flags | Note |
|---|---|---|---|
| `card_id` | S1 |  | random; employers see a per-organisation HMAC of it |
| `role_family_id` | S0 |  |  |
| `level_band` | S0 |  |  |
| `skill_keys` | S1 | F | at most 5, each held by at least k cards |
| `region_code` | S1 |  | metro, state or country |
| `work_modes` | S1 |  |  |
| `relocation_ok` | S1 |  |  |
| `active_this_month` | S1 |  |  |
| `visible` | S1 |  | false while the group is under k; counted, never returned |
| `expires_at` | S1 |  |  |
| `blocked_company_ids` | S1 |  |  |
| `blocked_domains` | S1 |  |  |
| `built_at` | S1 |  |  |

#### shared_candidate_card_stats

Owner **system** · RLS **yes** · item T-975 · retention: overwritten every 15 minutes

Counts only; holds no card and no user id.

| Column | Class | Flags | Note |
|---|---|---|---|
| `role_family_id` | S0 |  |  |
| `level_band` | S0 |  |  |
| `region_code` | S0 |  |  |
| `card_count` | S0 |  |  |
| `refreshed_at` | S0 |  |  |

### Discovery

#### start_roles

Owner **global** · RLS **no** · item T-865 · retention: with its search row; deleted when the role closes

One narrow row for each role that may be counted for a visitor of the start page. Holds no text and nothing a visitor said (T-865 D2).

| Column | Class | Flags | Note |
|---|---|---|---|
| `role_id` | S0 |  |  |
| `title_id` | S0 |  |  |
| `level` | S0 |  |  |
| `work_type` | S0 |  |  |
| `refuses_sponsor` | S0 |  |  |
| `needs_us_person` | S0 |  |  |
| `needs_clearance` | S0 |  |  |
| `pay_top_usd` | S0 |  |  |
| `mode` | S0 |  |  |
| `remote_us` | S0 |  |  |
| `in_us` | S0 |  |  |
| `place_ids` | S0 |  |  |
| `states` | S0 |  |  |
| `first_listed_at` | S0 |  |  |
| `hidden` | S0 |  |  |

### Employer

#### employer_permissions

Owner **system** · RLS **yes** · item T-967 · retention: kept as proof after withdrawal, removed with the organisation, by hand

RLS: the current organisation reads; written only by the employer definers (T-967 D5).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `company_id` | S0 |  | the crawled company the permission covers; no foreign key across the T-965 wall |
| `granted_by` | S1 |  |  |
| `text_version` | S0 |  |  |
| `consent_text` | S0 |  | the exact public text shown at the tap |
| `shows_description` | S0 |  | whether the shown text included the full description |
| `granted_at` | S1 |  |  |
| `withdrawn_at` | S1 |  |  |
| `withdrawn_by` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_claimed_jobs

Owner **system** · RLS **yes** · item T-967 · retention: kept with the organisation, removed with it, by hand

RLS: the current organisation reads. One active claim per job (partial unique index). Written only by definers.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `job_id` | S0 |  | the crawled jobs row; no foreign key across the wall |
| `permission_id` | S1 |  |  |
| `claimed_at` | S1 |  |  |
| `released_at` | S1 |  |  |
| `release_reason` | S1 |  | a code: withdrawn, org_unverified, domain_lapsed, job_duplicate, job_closed, board_unconfirmed, board_unchecked |
| `delivery_choice` | S1 |  | null until answered \| in_app \| email \| hiring_system |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### employer_link_requests

Owner **system** · RLS **yes** · item T-967 · retention: 90 days after it ends, then removed

RLS: the current organisation reads. Read by the link worker (T-967 part 2).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `created_by` | S1 |  |  |
| `url` | S1 |  | a pasted link; may name a competitor's board, so never logged |
| `status` | S1 |  | pending \| reading \| listing \| listed \| refused \| failed |
| `code` | S1 |  | a refusal code such as not_your_domain |
| `board_id` | S0 |  |  |
| `job_count` | S0 |  |  |
| `terminal_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Inbox

#### mail_addresses

Owner **user** · RLS **yes** · item T-1014 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-1014: way 1 and way 2 of T-1013. Leaves with the account; only the hash in mail_address_hashes stays.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `way` | S1 |  | application (employers write to it) \| forwarding (the person's own rule sends copies to it) |
| `domain` | S1 |  | the mail domain it is on; a second one stands in reserve |
| `enc_address` | S2 | EN | the address, sealed with the person's key |
| `address_hash` | S2 | H | keyed hash the gate finds it by |
| `mailbox_hash` | S2 | H | forwarding only: keyed hash of the person's own mailbox, without a tag |
| `state` | S1 |  | active \| paused \| closed |
| `replaced_at` | S1 |  | a newer one exists; an application address still accepts mail |
| `closed_at` | S1 |  |  |
| `drop_day` | S1 |  | the UTC day the two counts are for |
| `drops_own` | S1 |  | copies dropped that day which the person's own mailbox provably sent |
| `drops_other` | S1 |  | every other copy dropped that day; never counts toward a pause |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### mail_rule_targets

Owner **user** · RLS **yes** · item T-1014 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-1014: a forwarded copy is stored only when it is addressed to one of these. Old tags stay, because employers answer to the tag they were given.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `jobs_hash` | S2 | H | keyed hash of a +jobs address that was put on a form |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### mail_address_hashes

Owner **system** · RLS **yes** · item T-1014 · retention: for good: an address is never given twice

Written only by app_mail_address_claim, which also makes the mail_addresses row. No application role reads it.

| Column | Class | Flags | Note |
|---|---|---|---|
| `address_hash` | S2 | H | keyed hash of an address we gave out; no person, no time |

#### mail_address_refusals

Owner **global** · RLS **no** · item T-1014 · retention: with the board

T-1014: the next form of this board starts with the plain address. No person and no time in it.

| Column | Class | Flags | Note |
|---|---|---|---|
| `board_id` | S0 |  | the board whose form took the plain address after refusing another one |
| `way` | S0 |  | application (our mail domain) \| forwarding (an address with a tag) |
| `domain` | S0 |  | the refused mail domain, so a new one starts afresh; empty for a tag |

### Job search

#### user_role_marks

Owner **user** · RLS **yes** · item T-962 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-962: the mark stays on the role the person acted on. At most 500 marks per person (service).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `role_id` | S0 |  | the job role marked |
| `kind` | S1 |  | saved \| hidden |
| `created_at` | S1 |  |  |

#### saved_searches

Owner **user** · RLS **yes** · item T-963 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-963: matched as jobs arrive, never by re-running every search. At most 25 per person (service).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `name` | S2 | FN | what the person called the search; never in a log, event or URL |
| `filters` | S2 | FN | the search filters, with the text query, which can hold personal details |
| `cadence` | S1 |  | instant \| daily \| weekly: how often an email or push is sent |
| `by_email` | S1 |  |  |
| `by_push` | S1 |  |  |
| `paused` | S1 |  |  |
| `seen_seq` | S1 |  | how far through the job index this search has been matched |
| `boards_checked_at` | S1 |  | when the boards this search covers were last listed (T-963 demand) |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### saved_search_alerts

Owner **user** · RLS **yes** · item T-963 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-963: one row per person and role, so a job found by three searches, or posted again, alerts once.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `role_id` | S0 |  | the job role found |
| `search_id` | S1 |  | the search that found it first; null once that search is deleted |
| `found_at` | S1 |  |  |
| `read_at` | S1 |  |  |
| `emailed_at` | S1 |  |  |
| `pushed_at` | S1 |  |  |

#### saved_search_boards

Owner **system** · RLS **yes** · item T-963 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-963: at most 20 boards a search; read only by app_crawl_board_demand, so a live search makes its boards count as in demand. No name or text of a search.

| Column | Class | Flags | Note |
|---|---|---|---|
| `search_id` | S1 |  | the live search; the row goes with it |
| `board_id` | S0 |  | a board with open jobs the search covers |
| `user_id` | S1 |  | RLS key |
| `roles` | S1 |  | how many of its open roles the search covers |

### Discovery

#### source_candidates

Owner **global** · RLS **no** · item T-971 · retention: kept

Holds no user id and nothing a person typed. The registry's history, so it is kept.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `source_key` | S0 |  | the one key of the source: ats:<system>:<slug> or site:<host> |
| `url` | S0 |  | the address the key is stored with, built from the key |
| `finder` | S0 |  | common_crawl, homepage, posting_link, user, employer, directory or board_move |
| `found_at` | S0 |  |  |
| `evidence_url` | S0 | U | where it was first seen; for a person's submission only the address built from the key, never what they typed |
| `company_hint` | S0 | U | a name or domain from the place where it was found |
| `found_by_user` | S0 |  | true when it came from a person's submission; the person is not stored |
| `status` | S0 |  | proposed, accepted, rejected or duplicate |
| `reason` | S0 |  | why it was rejected, or same_jobs_as:<board id> for a duplicate |
| `attempts` | S0 |  |  |
| `next_check_at` | S0 |  |  |
| `decided_at` | S0 |  |  |
| `board_id` | S0 |  | the board it became when accepted |
| `moved_from_board_id` | S0 |  | the retired or failing board whose employer moved here |
| `seen_count` | S0 |  |  |
| `last_seen_at` | S0 |  |  |

#### source_finder_runs

Owner **global** · RLS **no** · item T-971 · retention: 90 days

One row per finder run. Holds no user data.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `finder` | S0 |  | common_crawl, homepage or posting_link |
| `cursor` | S0 |  | where the run stopped, so the next one resumes there |
| `requests` | S0 |  |  |
| `bytes` | S0 |  |  |
| `started_at` | S0 |  |  |
| `stopped_at` | S0 |  |  |
| `stop_reason` | S0 |  | done, requests, bytes, time, lease_lost or error |
| `leased_by` | S0 |  | worker id holding the run |
| `lease_until` | S0 |  |  |

#### source_finder_reports

Owner **global** · RLS **no** · item T-971 · retention: kept

One row per week. Counts only. Kept, so one week can be compared with the last.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `week_start` | S0 |  | the Monday (UTC) the week starts |
| `figures` | S0 |  | counts by finder and reason, dead share, budget use; no address, company or user |
| `created_at` | S0 |  |  |

#### start_role_cards

Owner **global** · RLS **no** · item T-865 · retention: a view over start_roles and the posting tables: no copy is kept

Facts about a posting that a visitor may be shown: no text, no link, no hidden role (T-865 D6, D-32).

| Column | Class | Flags | Note |
|---|---|---|---|
| `role_id` | S0 |  |  |
| `title` | S0 |  |  |
| `company` | S0 |  |  |
| `place` | S0 |  |  |
| `pay_min` | S0 |  |  |
| `pay_max` | S0 |  |  |
| `posted_at` | S0 |  |  |

### Platform

#### fill_switches

Owner **system** · RLS **yes** · item T-754 · retention: kept

Who may be filled for per hiring system where the person sends (T-754). Only definer functions read or write it. Never permission to send.

| Column | Class | Flags | Note |
|---|---|---|---|
| `system` | S0 |  |  |
| `audience` | S0 |  | nobody \| owner \| everyone |
| `entry_hash` | S0 |  | the fill register entry the switch was opened on |
| `pilot_user_id` | S1 |  | the pilot owner the switch was opened under |
| `closed_reason` | S0 |  |  |
| `closed_at` | S0 |  | own-account results before it do not count toward re-opening |
| `changed_at` | S0 |  |  |
| `changed_by` | S1 |  | support:<staff uuid> or system:fill_monitor |
| `trace_id` | S1 |  |  |

#### fill_pilot_results

Owner **system** · RLS **yes** · item T-754 · retention: kept

Own-account fill results (T-754). Append-only; written only by app_record_fill_pilot.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  | uuid v7 |
| `system` | S0 |  |  |
| `result` | S0 |  | passed \| blocked \| tagged \| unclear, on our own vendor account |
| `recorded_by` | S1 |  |  |
| `trace_id` | S1 |  |  |
| `recorded_at` | S0 |  |  |

### Apply engine

#### send_presses

Owner **user** · RLS **yes** · item T-1011 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-1011: one press covers one application at one version. At most one pending and one consumed press per application. Leaves with the application and the account.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `route` | S0 |  | runner: the only route a press may use |
| `client` | S0 |  | web \| mobile: where the person pressed |
| `draft_version` | S1 |  | the draft the person saw |
| `form_schema_id` | S0 |  | the stored form the screen was built from |
| `inputs_hash` | S1 | H | SHA-256 of every input the fill reads, as applications.approval_inputs |
| `view_hash` | S1 | H | SHA-256 of what the Send screen showed; the press names it |
| `statements` | S1 | UF | the statements the person agreed to, word for word: employer-authored text, never an answer value |
| `status` | S1 |  | pending \| consumed \| void |
| `void_reason` | S1 |  | revised \| form_changed \| switch_closed \| withdrawn |
| `attempt_id` | S1 |  | the runner attempt that took the press |
| `pressed_at` | S1 |  |  |
| `settled_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

### Discovery

#### public_roles

Owner **global** · RLS **no** · item T-964 · retention: with its role; a closed row goes to gone after 90 days

What a signed-out visitor may see of one role. description is stored for an employer copy only (check constraint). No user data, no report counts (T-964 D2).

| Column | Class | Flags | Note |
|---|---|---|---|
| `role_id` | S0 |  |  |
| `state` | S0 |  |  |
| `moved_to` | S0 |  |  |
| `closed_at` | S0 |  |  |
| `tier` | S0 |  |  |
| `primary_job_id` | S0 |  |  |
| `title` | S0 |  |  |
| `company_id` | S0 |  |  |
| `company_name` | S0 |  |  |
| `locations` | S0 |  |  |
| `place_ids` | S0 |  |  |
| `remote_type` | S0 |  |  |
| `remote_countries` | S0 |  |  |
| `pay_min` | S0 |  |  |
| `pay_max` | S0 |  |  |
| `pay_currency` | S0 |  |  |
| `seniority` | S0 |  |  |
| `sponsorship` | S0 |  |  |
| `first_listed_at` | S0 |  |  |
| `last_seen_at` | S0 |  |  |
| `skills` | S0 |  |  |
| `summary` | S0 |  |  |
| `description` | S0 |  |  |
| `postings` | S0 |  |  |
| `ghost_high` | S0 |  |  |
| `flagged` | S0 |  |  |
| `taken_down` | S0 |  |  |
| `refreshed_at` | S0 |  |  |

#### public_companies

Owner **global** · RLS **no** · item T-964 · retention: with its roles; removed when it has no public role

One row per company with a public role. A company only a user added has no row (T-964 D2).

| Column | Class | Flags | Note |
|---|---|---|---|
| `company_id` | S0 |  |  |
| `name` | S0 |  |  |
| `slug` | S0 |  |  |
| `domain` | S0 |  |  |
| `open_role_count` | S0 |  |  |
| `taken_down` | S0 |  |  |
| `refreshed_at` | S0 |  |  |

#### public_takedowns

Owner **global** · RLS **no** · item T-964 · retention: kept; lifted rows stay for the record

A request to hide a role or company from the public pages. note is staff-only and can hold a requester's contact details (S1). Written by the support definer functions only (T-964 D8).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S0 |  |  |
| `subject_kind` | S0 |  |  |
| `subject_id` | S0 |  |  |
| `reason` | S0 |  |  |
| `requested_via` | S0 |  |  |
| `note` | S1 |  |  |
| `created_by` | S0 |  |  |
| `created_at` | S0 |  |  |
| `lifted_at` | S0 |  |  |
| `lifted_by` | S0 |  |  |

#### public_role_pages

Owner **global** · RLS **no** · item T-964 · retention: a view over the public projection tables: no copy is kept

What a visitor may see of one role: flagged or taken-down shows as gone with no fact column (T-964 D3).

| Column | Class | Flags | Note |
|---|---|---|---|
| `role_id` | S0 |  |  |
| `state` | S0 |  |  |
| `moved_to` | S0 |  |  |
| `closed_at` | S0 |  |  |
| `tier` | S0 |  |  |
| `title` | S0 |  |  |
| `company_id` | S0 |  |  |
| `company_name` | S0 |  |  |
| `locations` | S0 |  |  |
| `remote_type` | S0 |  |  |
| `remote_countries` | S0 |  |  |
| `pay_min` | S0 |  |  |
| `pay_max` | S0 |  |  |
| `pay_currency` | S0 |  |  |
| `seniority` | S0 |  |  |
| `sponsorship` | S0 |  |  |
| `first_listed_at` | S0 |  |  |
| `last_seen_at` | S0 |  |  |
| `skills` | S0 |  |  |
| `summary` | S0 |  |  |
| `description` | S0 |  |  |
| `postings` | S0 |  |  |
| `ghost_high` | S0 |  |  |
| `refreshed_at` | S0 |  |  |

#### public_company_pages

Owner **global** · RLS **no** · item T-964 · retention: a view over the public projection tables: no copy is kept

A company page: no row when taken down or with no open role (T-964 D3).

| Column | Class | Flags | Note |
|---|---|---|---|
| `company_id` | S0 |  |  |
| `name` | S0 |  |  |
| `slug` | S0 |  |  |
| `domain` | S0 |  |  |
| `open_role_count` | S0 |  |  |
| `refreshed_at` | S0 |  |  |

#### public_company_roles

Owner **global** · RLS **no** · item T-964 · retention: a view over the public projection tables: no copy is kept

The open public roles of one company (T-964 D3).

| Column | Class | Flags | Note |
|---|---|---|---|
| `company_id` | S0 |  |  |
| `role_id` | S0 |  |  |
| `title` | S0 |  |  |
| `company_name` | S0 |  |  |
| `locations` | S0 |  |  |
| `remote_type` | S0 |  |  |
| `remote_countries` | S0 |  |  |
| `pay_min` | S0 |  |  |
| `pay_max` | S0 |  |  |
| `pay_currency` | S0 |  |  |
| `seniority` | S0 |  |  |
| `first_listed_at` | S0 |  |  |
| `summary` | S0 |  |  |

### Apply engine

#### step_fill_sessions

Owner **user** · RLS **yes** · item T-754 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-754: one open session per application, pinned to the form the person opened. No address, title or text of a page.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `application_id` | S1 |  |  |
| `system` | S0 |  | one of the seven person-sends systems |
| `tenant` | S1 |  | the employer's name in the vendor's address, from the job the person opened |
| `job_ref` | S1 |  | the vendor's job reference, from the job the person opened |
| `opened_at` | S1 |  |  |
| `last_press_at` | S1 |  | the person's last press of Fill this step |
| `trusted_press_at` | S1 |  | the person's own press in the page after our last fill; never where or on what |
| `ended_at` | S1 |  |  |
| `ended_reason` | S1 |  | site_confirmed \| user_reported \| check \| blocked \| closed_tab \| off_tenant \| permission_removed \| timeout \| stopped \| superseded |
| `trace_id` | S1 |  |  |

#### step_fills

Owner **user** · RLS **yes** · item T-754 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-754: one row per press: four counts and keys. No label, no value, no page text.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  | uuid v7 |
| `user_id` | S1 |  | RLS key |
| `session_id` | S1 |  |  |
| `step_no` | S1 |  | counted by the server |
| `filled` | S1 |  |  |
| `had_value` | S1 |  | fields that already held something and were left alone |
| `yours` | S1 |  | questions left for the person, as a number |
| `never_filled` | S1 |  |  |
| `s3_keys` | S1 |  | keys of sensitive answers filled; the key, never the answer (none today) |
| `trace_id` | S1 |  |  |
| `created_at` | S1 |  |  |

#### step_fill_checks

Owner **user** · RLS **yes** · item T-754 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-754 D16: a visible bot check or block page was met for this application; filling stops there for good.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `application_id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `kind` | S1 |  | check \| blocked |
| `seen_at` | S1 |  |  |

#### fill_notices_seen

Owner **user** · RLS **yes** · item T-754 · retention: until the user deletes it or the account (crypto-shred, D-16)

T-754: the person read the notice that a site may save what is typed before Submit.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `system` | S0 |  |  |
| `notice_version` | S0 |  |  |
| `seen_at` | S1 |  |  |

### Events

#### events

Owner **system** · RLS **yes** · item T-837 · retention: life of the host organisation; removed with it, by hand

RLS: the host and the organisations taking part; candidates read published events only; status only through event_transition.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `host_org_id` | S1 |  | null when Autopilot hosts |
| `kind` | S0 |  | fair \| info_session \| panel \| coffee_chats \| meetup |
| `place` | S0 |  | online \| in_person \| both |
| `access` | S0 |  | open \| school_email \| invitation |
| `status` | S1 |  | draft \| checking \| published \| live \| ended \| reported \| held \| cancelled; written only by event_transition |
| `title` | S1 | U | written by the host; public once published |
| `text` | S1 | U | plain text, at most 20,000 characters; public once published |
| `address` | S1 | U | in-person events only; public once published |
| `time_zone` | S0 |  |  |
| `starts_at` | S0 |  |  |
| `ends_at` | S0 |  |  |
| `capacity` | S0 |  |  |
| `slot_minutes` | S0 |  |  |
| `buffer_minutes` | S0 |  |  |
| `booking_opens_at` | S0 |  |  |
| `round2_opens_at` | S0 |  |  |
| `open_to_all_at` | S0 |  |  |
| `listed` | S0 |  |  |
| `is_test` | S0 |  |  |
| `created_by` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### event_orgs

Owner **system** · RLS **yes** · item T-837 · retention: with the event

RLS: the organisation's own rows; candidates read the accepted rows of published events.

| Column | Class | Flags | Note |
|---|---|---|---|
| `event_id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `role` | S1 |  | co_host \| employer |
| `state` | S1 |  | invited \| accepted \| declined \| withdrawn \| paused |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### event_booths

Owner **system** · RLS **yes** · item T-837 · retention: with the event

RLS: the organisation's own rows; candidates read booths of published events.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `event_id` | S1 |  |  |
| `org_id` | S1 |  |  |
| `text` | S1 | U | written by the employer; public once the event is published |
| `table_number` | S1 |  |  |
| `queue_state` | S1 |  | closed \| open \| paused |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### event_booth_jobs

Owner **system** · RLS **yes** · item T-837 · retention: with the event

RLS: through the booth's organisation; candidates read those of published events.

| Column | Class | Flags | Note |
|---|---|---|---|
| `booth_id` | S1 |  |  |
| `job_id` | S0 |  | a listed job; no foreign key across the T-965 wall |
| `created_at` | S1 |  |  |

#### event_sessions

Owner **system** · RLS **yes** · item T-837 · retention: with the event

RLS: the host and participating organisations; candidates read those of published events.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `event_id` | S1 |  |  |
| `type` | S0 |  | talk \| panel \| table |
| `title` | S1 | U | written by the host |
| `starts_at` | S0 |  |  |
| `ends_at` | S0 |  |  |
| `room` | S1 | U |  |
| `capacity` | S0 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### event_registrations

Owner **user** · RLS **yes** · item T-837 · retention: 12 months after it was made, for the met list

Writes only through definers (T-837 part 2); the employer role holds no grant.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `event_id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `state` | S1 |  | registered \| waitlisted \| cancelled |
| `checked_in_at` | S1 |  |  |
| `code_ref` | S1 |  | random reference behind the QR code; not a name |
| `device_check` | S1 |  | result of the device test, at most 1 KB |
| `reminders_sent` | S1 |  | which of week \| day \| hour went out |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### event_slots

Owner **system** · RLS **yes** · item T-837 · retention: 90 days after the event ends

No role holds a grant: audited definers only (T-837 part 3).

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `event_id` | S1 |  |  |
| `booth_id` | S1 |  |  |
| `mentor_id` | S1 |  | event_mentors comes with T-839 |
| `rep_id` | S1 |  |  |
| `starts_at` | S1 |  |  |
| `state` | S1 |  | open \| booked \| offered \| closed \| failed |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### event_bookings

Owner **user** · RLS **yes** · item T-837 · retention: 90 days after the event ends

Writes only through the booking definer (T-837 part 3); the employer role holds no grant.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `event_id` | S1 |  |  |
| `slot_id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `starts_at` | S1 |  |  |
| `state` | S1 |  | booked \| cancelled \| done \| missed |
| `joined_to` | S1 |  | the first row of a longer talk |
| `first_name` | S2 | U | typed by the student for a mentor chat only |
| `intro` | S2 | U | typed by the student for a mentor chat only |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

#### event_waitlist

Owner **user** · RLS **yes** · item T-837 · retention: 90 days after the event ends

Writes only through the waitlist definers (T-837 part 3b); the employer role holds no grant.

| Column | Class | Flags | Note |
|---|---|---|---|
| `id` | S1 |  |  |
| `event_id` | S1 |  |  |
| `target_kind` | S1 |  | event \| slot \| mentor_slot \| seat |
| `target_id` | S1 |  |  |
| `user_id` | S1 |  | RLS key |
| `seq` | S1 |  | the order places are offered in |
| `state` | S1 |  | waiting \| offered \| taken \| passed \| left \| expired |
| `offer_ends_at` | S1 |  |  |
| `created_at` | S1 |  |  |
| `updated_at` | S1 |  |  |

