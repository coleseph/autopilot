/**
 * Which side of the T-965 wall every table in `public` is on (AC 1). employer-role.int.test.ts
 * fails on a table missing here, so a new table cannot ship without this decision.
 *
 * - `candidate`: a candidate’s data, or reference data the candidate product reads.
 * - `system`: platform-internal (staff, audit export, scheduler, outbox).
 * - `employer`: employer tables; the only ones the employer role may touch.
 * - `shared`: copies a candidate chose to share. The employer role holds no grant on them; it
 *   reads them only through audited SECURITY DEFINER functions (D9).
 *
 * The employer role must hold no privilege on a candidate, system or shared table.
 */
export type TableSide = 'candidate' | 'system' | 'employer' | 'shared';

export const TABLE_OWNERS: Readonly<
  Record<string, { readonly side: TableSide; readonly why: string }>
> = {
  account_flags: { side: 'system', why: 'Platform: platform-internal (T-510)' },
  agent_actions: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-607)' },
  agent_runs: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-607)' },
  answers: { side: 'candidate', why: 'Answers: the candidate’s own rows (T-206)' },
  application_answers: { side: 'candidate', why: 'Answers: the candidate’s own rows (T-404)' },
  application_drafts: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-412)' },
  application_events: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-107)' },
  application_snapshots: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-411)' },
  applications: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-107)' },
  artifacts: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-411)' },
  attempt_traces: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-405)' },
  audit_events: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-105)' },
  audit_export_cursor: { side: 'system', why: 'Platform: platform-internal (T-112)' },
  audit_export_days: { side: 'system', why: 'Platform: platform-internal (T-112)' },
  auto_attempts: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-409)' },
  billing_card_exceptions: { side: 'system', why: 'Platform: platform-internal (T-508)' },
  billing_customers: { side: 'system', why: 'Platform: platform-internal (T-508)' },
  companies: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-304)',
  },
  company_boards: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-304)',
  },
  board_proposals: {
    side: 'system',
    why: 'Discovery: platform-internal proposals of moved boards (T-829)',
  },
  company_page_requests: {
    side: 'candidate',
    why: 'Discovery: careers pages the candidate asked to add (T-951)',
  },
  consents: { side: 'candidate', why: 'Identity: the candidate’s own rows (T-210)' },
  contact_suppressions: { side: 'system', why: 'Coach/agents: platform-internal (T-604)' },
  contacts: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-604)' },
  crawl_board_runs: { side: 'system', why: 'Discovery: the crawl ledger, one row per run (T-828)' },
  crawl_latency_hourly: {
    side: 'system',
    why: 'Discovery: counts behind the crawl measures (T-828)',
  },
  crawl_measures: { side: 'system', why: 'Discovery: the hourly crawl measures (T-828)' },
  crawl_board_events: { side: 'system', why: 'Discovery: platform-internal crawl log (T-950)' },
  crawl_host_holds: { side: 'system', why: 'Discovery: platform-internal crawl state (T-950)' },
  deletion_requests: { side: 'system', why: 'Platform: platform-internal (T-210)' },
  deploy_state: { side: 'system', why: 'Platform: the deployed commit, platform-internal (T-959)' },
  email_events: { side: 'candidate', why: 'Inbox: the candidate’s own rows (T-504)' },
  email_fingerprints: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-510)' },
  email_rules: { side: 'candidate', why: 'Inbox: the candidate’s own rows (T-501)' },
  email_soft_bounces: { side: 'system', why: 'Platform: platform-internal (T-717)' },
  email_suppressions: { side: 'system', why: 'Platform: platform-internal (T-717)' },
  employer_audit_events: {
    side: 'employer',
    why: 'employer side, scoped by organisation (T-965 D5)',
  },
  employer_form_drafts: {
    side: 'employer',
    why: 'employer side, scoped by organisation: the form being edited (T-968)',
  },
  employer_form_versions: {
    side: 'employer',
    why: 'employer side, scoped by organisation: append-only published forms (T-968 D8)',
  },
  event_booth_jobs: {
    side: 'employer',
    why: 'employer side, scoped by organisation through the booth: featured jobs (T-837)',
  },
  event_booths: {
    side: 'employer',
    why: 'employer side, scoped by organisation: one booth per participating employer (T-837)',
  },
  event_bookings: {
    side: 'candidate',
    why: 'Events: the candidate’s own rows; the employer role holds no grant (T-837)',
  },
  event_orgs: {
    side: 'employer',
    why: 'employer side, scoped by organisation: who takes part in an event (T-837)',
  },
  event_registrations: {
    side: 'candidate',
    why: 'Events: the candidate’s own rows; the employer role holds no grant (T-837)',
  },
  event_sessions: {
    side: 'employer',
    why: 'employer side, scoped through the event the organisation hosts or joins (T-837)',
  },
  event_slots: {
    side: 'shared',
    why: 'booth and mentor slots; no grant to any role, audited definers only (T-837 part 3)',
  },
  events: {
    side: 'employer',
    why: 'employer side, scoped to the host and the organisations taking part; status only through event_transition (T-837)',
  },
  org_affiliations: {
    side: 'employer',
    why: 'employer side, scoped to either organisation of the pair; written only by the affiliation definers (T-836)',
  },
  employer_domain_claims: {
    side: 'employer',
    why: 'employer side, scoped by organisation (T-966 D1)',
  },
  employer_invitations: {
    side: 'employer',
    why: 'employer side, scoped by organisation (T-965 D5)',
  },
  employer_permissions: {
    side: 'employer',
    why: 'employer side, scoped by organisation: the recorded permission to show crawled jobs (T-967)',
  },
  employer_claimed_jobs: {
    side: 'employer',
    why: 'employer side, scoped by organisation: which crawled jobs it claimed (T-967)',
  },
  employer_link_requests: {
    side: 'employer',
    why: 'employer side, scoped by organisation: links it pasted, read by the link worker (T-967)',
  },
  employer_jobs: {
    side: 'employer',
    why: 'employer side, scoped by organisation: the jobs it writes (T-968)',
  },
  employer_memberships: {
    side: 'employer',
    why: 'employer side, scoped by organisation (T-965 D5)',
  },
  employer_orgs: { side: 'employer', why: 'employer side, scoped by organisation (T-965 D5)' },
  employer_self_id_snapshots: {
    side: 'shared',
    why: 'suppressed self-ID counts, read only through employer_self_id_counts (T-968 D7)',
  },
  employer_self_id_tallies: {
    side: 'shared',
    why: 'per-job tallies of the self-ID answers candidates sent; no grant, read only through employer_self_id_counts (T-968 D7)',
  },
  employer_users: { side: 'employer', why: 'employer side, scoped by organisation (T-965 D5)' },
  employer_verification_disputes: {
    side: 'employer',
    why: 'employer side, staff-only: the employer role holds no grant (T-966 D4)',
  },
  entitlements: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-508)' },
  experience_facts: { side: 'candidate', why: 'Experience: the candidate’s own rows (T-203)' },
  experience_items: { side: 'candidate', why: 'Experience: the candidate’s own rows (T-203)' },
  export_jobs: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-210)' },
  extension_pairings: { side: 'candidate', why: 'Identity: the candidate’s own rows (T-103)' },
  feature_flag_overrides: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-111)' },
  feature_flags: {
    side: 'candidate',
    why: 'Platform: reference data the candidate product reads (T-111)',
  },
  field_mapping_confirmations: {
    side: 'candidate',
    why: 'Answers: the candidate’s own rows (T-956)',
  },
  field_mappings: {
    side: 'candidate',
    why: 'Applying: reference data the candidate product reads (T-405)',
  },
  files: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-109)' },
  form_schemas: {
    side: 'candidate',
    why: 'Applying: reference data the candidate product reads (T-405)',
  },
  geo_places: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-306)',
  },
  gmail_connect_ledger: {
    side: 'candidate',
    why: 'Inbox: the lifetime count of Gmail connections, read by definer functions only (T-1018)',
  },
  gmail_connections: { side: 'candidate', why: 'Inbox: the candidate’s own rows (T-504)' },
  intent_lexicon: {
    side: 'candidate',
    why: 'Answers: reference data the candidate product reads (T-205)',
  },
  interview_items: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-506)' },
  interview_invitations: {
    side: 'candidate',
    why: 'Coach/agents: what the candidate’s interview invitations said (T-847)',
  },
  intro_requests: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-846)' },
  intro_versions: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-846)' },
  guest_starts: {
    side: 'system',
    why: 'Start chat: a visitor without an account, sealed; only autopilot_guest reads it (T-863)',
  },
  invites: {
    side: 'candidate',
    why: 'Identity: sign-up invitations, the inviter’s own rows (T-991)',
  },
  job_embeddings: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-308)',
  },
  job_enrichments: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-306)',
  },
  job_knockouts: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-306)',
  },
  job_locations: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-306)',
  },
  job_raw: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-301)',
  },
  job_requirements: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-306)',
  },
  job_role_events: { side: 'system', why: 'Discovery: role history, platform-internal (T-961)' },
  job_roles: { side: 'system', why: 'Discovery: role identity, platform-internal (T-961)' },
  job_search: { side: 'system', why: 'Discovery: search read model, platform-internal (T-961)' },
  source_candidates: {
    side: 'system',
    why: 'Discovery: sources the finders proposed, platform-internal (T-971)',
  },
  source_finder_runs: {
    side: 'system',
    why: 'Discovery: finder run log, platform-internal (T-971)',
  },
  start_roles: { side: 'system', why: 'Discovery: narrow count table for the start page (T-865)' },
  job_runs: { side: 'system', why: 'Platform: platform-internal (T-703)' },
  job_sources: {
    side: 'candidate',
    why: 'Discovery: reference data the candidate product reads (T-301)',
  },
  jobs: { side: 'candidate', why: 'Discovery: reference data the candidate product reads (T-306)' },
  known_devices: { side: 'candidate', why: 'Identity: the candidate’s own rows (T-510)' },
  llm_batches: { side: 'system', why: 'Platform: platform-internal (T-713)' },
  llm_calls: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-106)' },
  llm_reservations: { side: 'system', why: 'Platform: platform-internal (T-712)' },
  llm_response_cache: { side: 'system', why: 'Platform: platform-internal (T-712)' },
  llm_spend_days: { side: 'system', why: 'Platform: platform-internal (T-712)' },
  matches: { side: 'candidate', why: 'Matching: the candidate’s own rows (T-309)' },
  needs_you_items: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-410)' },
  notification_unsubscribe_tokens: { side: 'system', why: 'Platform: platform-internal (T-717)' },
  notifications: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-509)' },
  onboarding_steps: { side: 'candidate', why: 'Identity: the candidate’s own rows (T-208)' },
  outbound_drafts: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-607)' },
  outbox: { side: 'system', why: 'Platform: platform-internal (T-107)' },
  outcome_facts: { side: 'candidate', why: 'Insights: the candidate’s own rows (T-507)' },
  outreach_crawls: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-604)' },
  payment_fingerprints: { side: 'system', why: 'Platform: platform-internal (T-508)' },
  portfolio_sites: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-605)' },
  posting_detail_queue: { side: 'system', why: 'Discovery: platform-internal crawl state (T-821)' },
  posting_quarantine: { side: 'system', why: 'Discovery: platform-internal crawl state (T-822)' },
  posting_report_flags: {
    side: 'candidate',
    why: 'Matching: reference data the candidate product reads (T-301)',
  },
  posting_reports: { side: 'candidate', why: 'Matching: the candidate’s own rows (T-301)' },
  practice_schedule: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-602)' },
  practice_sessions: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-602)' },
  prep_packs: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-601)' },
  profile_answer_overrides: {
    side: 'candidate',
    why: 'Profiles: the candidate’s own rows (T-202)',
  },
  profile_preferences: { side: 'candidate', why: 'Profiles: the candidate’s own rows (T-204)' },
  profile_resume_variants: { side: 'candidate', why: 'Profiles: the candidate’s own rows (T-202)' },
  profile_titles: { side: 'candidate', why: 'Profiles: the candidate’s own rows (T-202)' },
  profiles: { side: 'candidate', why: 'Profiles: the candidate’s own rows (T-202)' },
  projects: { side: 'candidate', why: 'Experience: the candidate’s own rows (T-203)' },
  push_subscriptions: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-509)' },
  question_answers: { side: 'candidate', why: 'Answers: the candidate’s own rows (T-956)' },
  question_intents: {
    side: 'candidate',
    why: 'Answers: reference data the candidate product reads (T-205)',
  },
  question_observations: { side: 'candidate', why: 'Answers: the candidate’s own rows (T-205)' },
  recommendations: { side: 'candidate', why: 'Insights: the candidate’s own rows (T-507)' },
  experience_notes: { side: 'candidate', why: 'Experience: the candidate’s own draft (T-741)' },
  resume_imports: { side: 'candidate', why: 'Experience: the candidate’s own rows (T-203)' },
  saved_links: { side: 'candidate', why: 'Discovery: the candidate’s own rows (T-408)' },
  send_approval_profiles: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-955)' },
  send_approvals: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-955)' },
  send_permits: { side: 'candidate', why: 'Applying: the candidate’s own rows (T-957)' },
  send_pilot_census: { side: 'system', why: 'Platform: pilot evidence, platform-internal (T-959)' },
  send_pilot_owner: { side: 'system', why: 'Platform: pilot evidence, platform-internal (T-959)' },
  send_pilot_reviews: {
    side: 'system',
    why: 'Platform: pilot evidence, platform-internal (T-959)',
  },
  auto_runner_slots: {
    side: 'system',
    why: 'Platform: places for runner attempts per hiring system, platform-internal (T-759)',
  },
  send_pilot_runs: { side: 'system', why: 'Platform: pilot evidence, platform-internal (T-959)' },
  send_route_health: {
    side: 'system',
    why: 'Platform: daily send health counts, platform-internal (T-959)',
  },
  fill_switches: {
    side: 'system',
    why: 'Platform: the per-system fill switch, platform-internal (T-754)',
  },
  fill_pilot_results: {
    side: 'system',
    why: 'Platform: own-account fill results, platform-internal (T-754)',
  },
  send_routes: {
    side: 'system',
    why: 'Platform: the per-system send switch, platform-internal (T-959)',
  },
  step_fill_sessions: {
    side: 'candidate',
    why: 'Apply engine: the person’s own fill sessions (T-754)',
  },
  step_fills: { side: 'candidate', why: 'Apply engine: the person’s own fill counts (T-754)' },
  step_fill_checks: {
    side: 'candidate',
    why: 'Apply engine: a visible check the person met (T-754)',
  },
  fill_notices_seen: { side: 'candidate', why: 'Apply engine: the notice the person read (T-754)' },
  saved_searches: {
    side: 'candidate',
    why: 'Job search: the person’s own saved searches (T-963)',
  },
  saved_search_alerts: {
    side: 'candidate',
    why: 'Job search: the person’s own new-match alerts (T-963)',
  },
  employer_answers: {
    side: 'candidate',
    why: 'Apply engine: the person’s own current employer and whether to apply there (T-998)',
  },
  send_presses: {
    side: 'candidate',
    why: 'Apply engine: the person’s own press of Send for one application (T-1011)',
  },
  candidate_visibility: {
    side: 'candidate',
    why: 'Visibility: the candidate’s own opt-in row (T-975)',
  },
  candidate_visibility_blocks: {
    side: 'candidate',
    why: 'Visibility: the candidate’s own block list (T-975)',
  },
  shared_candidate_cards: {
    side: 'shared',
    why: 'Visibility: the card a candidate chose to share, no user id; read only through definer functions (T-975)',
  },
  shared_candidate_card_stats: {
    side: 'system',
    why: 'Visibility: counts only, platform-internal (T-975)',
  },
  seniority_levels: {
    side: 'candidate',
    why: 'Catalog: reference data the candidate product reads (T-201)',
  },
  shared_test_copies: {
    side: 'shared',
    why: 'test stand-in for a candidate-shared copy, read only through employer_read_shared; T-969 replaces it',
  },
  skills: { side: 'candidate', why: 'Experience: the candidate’s own rows (T-203)' },
  staff_audit_events: { side: 'system', why: 'Platform: platform-internal (T-512)' },
  staff_enrolments: { side: 'system', why: 'Platform: platform-internal (T-512)' },
  staff_security_keys: { side: 'system', why: 'Platform: platform-internal (T-512)' },
  staff_users: { side: 'system', why: 'Platform: platform-internal (T-512)' },
  story_bank: { side: 'candidate', why: 'Coach/agents: the candidate’s own rows (T-601)' },
  stripe_webhook_events: { side: 'system', why: 'Platform: platform-internal (T-508)' },
  submission_terms_confirmations: { side: 'system', why: 'Platform: platform-internal (T-953)' },
  subscriptions: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-508)' },
  support_access_grants: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-512)' },
  system_checks: {
    side: 'candidate',
    why: 'Platform: reference data the candidate product reads (T-602)',
  },
  terms_page_snapshots: { side: 'system', why: 'Platform: platform-internal (T-953)' },
  terms_review_tasks: { side: 'system', why: 'Platform: platform-internal (T-953)' },
  title_catalog: {
    side: 'candidate',
    why: 'Catalog: reference data the candidate product reads (T-201)',
  },
  title_families: {
    side: 'candidate',
    why: 'Catalog: reference data the candidate product reads (T-201)',
  },
  title_family_question_packs: {
    side: 'candidate',
    why: 'Catalog: reference data the candidate product reads (T-207)',
  },
  undo_log: { side: 'candidate', why: 'Inbox: the candidate’s own rows (T-504)' },
  usage_ledger: { side: 'candidate', why: 'Platform: the candidate’s own rows (T-508)' },
  user_audit_salts: { side: 'system', why: 'Platform: platform-internal (T-112)' },
  user_boards: { side: 'candidate', why: 'Discovery: the boards the candidate added (T-894)' },
  user_settings: { side: 'candidate', why: 'Identity: the candidate’s own rows (T-101)' },
  users: { side: 'candidate', why: 'Identity: the candidate’s own rows (T-101)' },
  voice_profile: { side: 'candidate', why: 'Experience: the candidate’s own rows (T-209)' },
  worker_slots: { side: 'system', why: 'Platform: platform-internal (T-702)' },
};
