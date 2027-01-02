/**
 * The second part of TABLE_OWNERS (table-owners.ts), split off for the file length budget (T-887).
 * The same rules hold. A table named in both parts does not compile.
 */
export type TableSide = 'candidate' | 'system' | 'employer' | 'shared';

export const MORE_TABLE_OWNERS = {
  candidate_visibility: {
    side: 'candidate',
    why: 'Visibility: the candidate’s own opt-in row (T-975)',
  },
  candidate_visibility_blocks: {
    side: 'candidate',
    why: 'Visibility: the candidate’s own block list (T-975)',
  },
  shared_applications: {
    side: 'shared',
    why: 'the copy of an application its organisation received, read only through employer_* functions (T-969)',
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
} satisfies Readonly<Record<string, { readonly side: TableSide; readonly why: string }>>;
