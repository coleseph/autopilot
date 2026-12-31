/** Domain: coach (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, hmac, pk, timestamps } from './columns.js';
import { applications } from './applying.js';
import { companies, jobs } from './discovery.js';
import { users } from './identity.js';
import { experienceItems } from './experience.js';
import { emailEvents } from './inbox.js';
import { files } from './storage.js';

/** interview_items (user, T-506). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const interviewItems = pgTable(
  'interview_items',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id').references(() => applications.id, {
      onDelete: 'cascade',
    }), // S1
    emailEventId: uuid('email_event_id').references(() => emailEvents.id), // S1
    schedulingUrl: text('scheduling_url'), // S2 U
    deadlineAt: timestamp('deadline_at', TZ), // S1
    status: text('status').notNull(), // S1
    scheduledAt: timestamp('scheduled_at', TZ), // S1
    thankYouSentAt: timestamp('thank_you_sent_at', TZ), // S1
    provider: text('provider'), // S0
    senderVerified: boolean('sender_verified').default(false).notNull(), // S1
    /** When the organizer cancelled the invitation (T-847); the item stays so the person sees it. */
    cancelledAt: timestamp('cancelled_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('interview_items_application_id_idx').on(t.applicationId),
    index('interview_items_email_event_id_idx').on(t.emailEventId),

    index('interview_items_user_idx').on(t.userId),
    uniqueIndex('interview_items_user_event_key')
      .on(t.userId, t.emailEventId)
      .where(sql`email_event_id is not null`),
    check(
      'interview_items_status_ck',
      sql`${t.status} in ('to_schedule', 'scheduled', 'done', 'dismissed')`,
    ),
    check(
      'interview_items_provider_ck',
      sql`${t.provider} is null or ${t.provider} in ('calendly', 'goodtime', 'greenhouse', 'other')`,
    ),
  ],
);

/** prep_packs (user, T-601). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const prepPacks = pgTable(
  'prep_packs',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id').references(() => applications.id, {
      onDelete: 'cascade',
    }), // S1
    questions: jsonb('questions'), // S1 F
    /** Unused since T-601 part 3 (claims live in `brief`); dropped by a later contract step. */
    companyBrief: text('company_brief'), // S1 F
    sources: jsonb('sources'), // S0 U
    factIds: uuid('fact_ids').array(), // S1
    interviewItemId: uuid('interview_item_id').references(() => interviewItems.id, {
      onDelete: 'set null',
    }), // S1
    stage: text('stage').default('unknown').notNull(), // S1
    status: text('status').default('building').notNull(), // S1
    briefStatus: text('brief_status'), // S1
    brief: jsonb('brief'), // S1 F
    promptVersions: jsonb('prompt_versions'), // S0
    packVersion: integer('pack_version'), // S0
    ...timestamps(),
  },
  (t) => [
    index('prep_packs_application_id_idx').on(t.applicationId),
    index('prep_packs_interview_item_id_idx').on(t.interviewItemId),

    index('prep_packs_user_idx').on(t.userId),
    uniqueIndex('prep_packs_user_application_key')
      .on(t.userId, t.applicationId)
      .where(sql`application_id is not null`),
    check(
      'prep_packs_stage_ck',
      sql`${t.stage} in ('recruiter_screen', 'hiring_manager', 'technical', 'onsite', 'unknown')`,
    ),
    check('prep_packs_status_ck', sql`${t.status} in ('building', 'ready', 'partial', 'failed')`),
    check(
      'prep_packs_brief_status_ck',
      sql`${t.briefStatus} is null or ${t.briefStatus} in ('ready', 'unavailable', 'thin')`,
    ),
  ],
);

/** story_bank (user, T-601). Retention: until the user deletes it or the account (crypto-shred, D-16). Free text may contain special-category details the user chose to write; excluded from analytics. */
export const storyBank = pgTable(
  'story_bank',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    title: text('title').notNull(), // S1 F
    situation: text('situation'), // S1 F
    task: text('task'), // S1 F
    action: text('action').notNull(), // S1 F
    result: text('result'), // S1 F
    factIds: uuid('fact_ids').array(), // S1
    questionIds: uuid('question_ids').array(), // S1
    itemId: uuid('item_id').references(() => experienceItems.id, { onDelete: 'cascade' }), // S1
    storyKey: text('story_key'), // S0
    competencies: text('competencies').array(), // S1
    editedAt: timestamp('edited_at', TZ), // S1
    hiddenAt: timestamp('hidden_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('story_bank_item_id_idx').on(t.itemId),

    index('story_bank_user_idx').on(t.userId),
    uniqueIndex('story_bank_user_story_key')
      .on(t.userId, t.storyKey)
      .where(sql`story_key is not null`),
    // AC 1 (T-601): a story always cites at least one fact.
    check(
      'story_bank_cites_facts_ck',
      sql`${t.factIds} is not null and cardinality(${t.factIds}) > 0`,
    ),
  ],
);

/** practice_sessions (user, T-602). Retention: audio 24 h; rest until deleted. */
export const practiceSessions = pgTable(
  'practice_sessions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    prepPackId: uuid('prep_pack_id').references(() => prepPacks.id, { onDelete: 'cascade' }), // S1
    questionId: uuid('question_id'), // S1
    audioFileId: uuid('audio_file_id').references(() => files.id), // S2 P
    audioDeletedAt: timestamp('audio_deleted_at', TZ), // S1
    transcript: text('transcript'), // S2 F
    rubricScores: jsonb('rubric_scores'), // S1
    feedback: text('feedback'), // S1 F
    mode: text('mode'), // S1
    status: text('status').notNull().default('awaiting_answer'), // S1
    questionKey: text('question_key'), // S1
    questionText: text('question_text'), // S1 F
    durationMs: integer('duration_ms'), // S1
    metrics: jsonb('metrics'), // S1
    judgement: jsonb('judgement'), // S2 F
    scoreKey: text('score_key'), // S0
    rubricVersion: integer('rubric_version'), // S0
    sttProvider: text('stt_provider'), // S0
    sttJobId: uuid('stt_job_id'), // S1
    failure: text('failure'), // S1
    ...timestamps(),
  },
  (t) => [
    index('practice_sessions_audio_file_id_idx').on(t.audioFileId),
    index('practice_sessions_prep_pack_id_idx').on(t.prepPackId),

    index('practice_sessions_user_idx').on(t.userId),
    index('practice_sessions_score_key_idx').on(t.userId, t.scoreKey, t.rubricVersion),
    uniqueIndex('practice_sessions_audio_file_key')
      .on(t.audioFileId)
      .where(sql`${t.audioFileId} IS NOT NULL`),
    check('practice_sessions_mode_ck', sql`${t.mode} IS NULL OR ${t.mode} IN ('voice', 'text')`),
    check(
      'practice_sessions_status_ck',
      sql`${t.status} IN ('awaiting_answer', 'transcribing', 'scoring', 'done', 'failed')`,
    ),
    check(
      'practice_sessions_failure_ck',
      sql`${t.failure} IS NULL OR ${t.failure} IN ('stt_failed', 'too_short', 'too_long', 'no_speech', 'score_unavailable')`,
    ),
    check(
      'practice_sessions_question_key_ck',
      sql`${t.questionKey} IS NULL OR ${t.questionKey} ~ '^(pack|req|common):[A-Za-z0-9_-]{1,64}$'`,
    ),
    check(
      'practice_sessions_question_text_ck',
      sql`${t.questionText} IS NULL OR char_length(${t.questionText}) <= 400`,
    ),
    check(
      'practice_sessions_duration_ck',
      sql`${t.durationMs} IS NULL OR ${t.durationMs} BETWEEN 0 AND 180000`,
    ),
  ],
);

/** practice_schedule (user, T-602). Leitner box per question. Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const practiceSchedule = pgTable(
  'practice_schedule',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    questionKey: text('question_key').notNull(), // S1
    box: integer('box').notNull(), // S1
    dueAt: timestamp('due_at', TZ).notNull(), // S1
    lastScore: integer('last_score').notNull(), // S1
    lastSessionId: uuid('last_session_id').references(() => practiceSessions.id, {
      onDelete: 'set null',
    }), // S1
    ...timestamps(),
  },
  (t) => [
    index('practice_schedule_last_session_id_idx').on(t.lastSessionId),

    uniqueIndex('practice_schedule_user_question_key').on(t.userId, t.questionKey),
    index('practice_schedule_due_idx').on(t.userId, t.dueAt),
    check('practice_schedule_box_ck', sql`${t.box} BETWEEN 1 AND 5`),
    check('practice_schedule_score_ck', sql`${t.lastScore} BETWEEN 0 AND 100`),
    check(
      'practice_schedule_question_key_ck',
      sql`${t.questionKey} ~ '^(pack|req|common):[A-Za-z0-9_-]{1,64}$'`,
    ),
  ],
);

/** system_checks (global, T-602). Worker-written health facts the feature flags read (the AI opt-out check). */
export const systemChecks = pgTable(
  'system_checks',
  {
    name: text('name').primaryKey(), // S0
    ok: boolean('ok').notNull(), // S0
    checkedAt: timestamp('checked_at', TZ).notNull(), // S0
    detailCode: text('detail_code'), // S0
  },
  (t) => [
    check('system_checks_name_ck', sql`${t.name} ~ '^[a-z][a-z0-9_]{0,63}$'`),
    check(
      'system_checks_detail_ck',
      sql`${t.detailCode} IS NULL OR ${t.detailCode} ~ '^[a-z][a-z0-9_]{0,63}$'`,
    ),
  ],
);

/** agent_runs (user, T-607). Retention: 1 year. */
export const agentRuns = pgTable(
  'agent_runs',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    agentType: text('agent_type').notNull(), // S1
    status: text('status').notNull(), // S1
    budget: jsonb('budget'), // S1
    startedAt: timestamp('started_at', TZ).notNull(), // S1
    endedAt: timestamp('ended_at', TZ), // S1
    killedBy: text('killed_by'), // S1
    /** The user request's outbox key (T-604 9d); a second start with the same key reuses this run. */
    requestKey: text('request_key'), // S1
    ...timestamps(),
  },
  (t) => [
    index('agent_runs_user_idx').on(t.userId),
    uniqueIndex('agent_runs_user_request_key')
      .on(t.userId, t.requestKey)
      .where(sql`request_key is not null`),
    check(
      'agent_runs_request_key_ck',
      sql`${t.requestKey} IS NULL OR ${t.requestKey} ~ '^[a-z_]{1,32}:[a-z_]{1,32}:[0-9a-f-]{36}:[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
    ),
  ],
);

/** agent_actions (user, T-607). Retention: 1 year. */
export const agentActions = pgTable(
  'agent_actions',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    runId: uuid('run_id').references(() => agentRuns.id, { onDelete: 'cascade' }), // S1
    kind: text('kind').notNull(), // S1
    target: text('target'), // S2
    draftId: uuid('draft_id'), // S1
    status: text('status').notNull(), // S1
    approvedAt: timestamp('approved_at', TZ), // S1
    approvedSessionId: text('approved_session_id'), // S1
    executedAt: timestamp('executed_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('agent_actions_user_idx').on(t.userId),
    index('agent_actions_run_idx').on(t.runId),
    check(
      'agent_actions_status_ck',
      sql`${t.status} in ('pending_approval', 'approved', 'rejected', 'executed', 'expired')`,
    ),
  ],
);

/** outbound_drafts (user, T-607). Retention: 1 year. */
export const outboundDrafts = pgTable(
  'outbound_drafts',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    actionId: uuid('action_id').references(() => agentActions.id, { onDelete: 'cascade' }), // S1
    channel: text('channel').notNull(), // S1
    recipientName: text('recipient_name'), // S2 N
    recipientEmail: text('recipient_email'), // S2 N
    subject: text('subject'), // S1 F
    body: text('body'), // S1 F
    factIds: uuid('fact_ids').array(), // S1
    ...timestamps(),
  },
  (t) => [
    index('outbound_drafts_action_id_idx').on(t.actionId),
    index('outbound_drafts_user_idx').on(t.userId),
  ],
);

/** contacts (user, T-604). Retention: 1 year after last use; deleted with the user. Data about people who are not users: minimised, never shared across users, no bulk export (AB-14). */
export const contacts = pgTable(
  'contacts',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    companyId: uuid('company_id').references(() => companies.id), // S0
    name: text('name').notNull(), // S2 N
    roleTitle: text('role_title'), // S1 F
    email: text('email'), // S2 N (null: a person found without a published address)
    emailHash: hmac('email_hash'), // S2 H
    jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'set null' }), // S0
    roleBucket: text('role_bucket'), // S1
    lastUsedAt: timestamp('last_used_at', TZ), // S1
    sourceUrl: text('source_url'), // S0
    source: text('source'), // S1
    suppressed: boolean('suppressed').default(false).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    index('contacts_company_id_idx').on(t.companyId),
    index('contacts_job_id_idx').on(t.jobId),

    index('contacts_user_idx').on(t.userId),
    uniqueIndex('contacts_user_email_hash_key')
      .on(t.userId, t.emailHash)
      .where(sql`${t.emailHash} IS NOT NULL`),
    check('contacts_source_ck', sql`${t.source} IN ('user', 'company_page')`),
    check(
      'contacts_role_bucket_ck',
      sql`${t.roleBucket} IS NULL OR ${t.roleBucket} IN ('hiring_manager', 'recruiter', 'team_member', 'role_address')`,
    ),
    check('contacts_email_hash_ck', sql`(${t.email} IS NULL) = (${t.emailHash} IS NULL)`),
  ],
);

/** outreach_crawls (user, T-604 9d). Retention: 30 days. One row per user and company. */
export const outreachCrawls = pgTable(
  'outreach_crawls',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id), // S0
    crawledAt: timestamp('crawled_at', TZ).notNull(), // S1
    pagesRead: integer('pages_read').notNull(), // S1
    found: integer('found').notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    index('outreach_crawls_company_id_idx').on(t.companyId),

    uniqueIndex('outreach_crawls_user_company_key').on(t.userId, t.companyId),
    check('outreach_crawls_pages_ck', sql`${t.pagesRead} >= 1`),
    check('outreach_crawls_found_ck', sql`${t.found} >= 0`),
  ],
);

/** contact_suppressions (system, T-604). Retention: kept indefinitely (opt-out proof). */
export const contactSuppressions = pgTable(
  'contact_suppressions',
  {
    id: pk(),
    emailHash: hmac('email_hash'), // S2 H
    source: text('source'), // S0
    keyVersion: integer('key_version').default(1).notNull(), // S0
    ...timestamps(),
  },
  (t) => [uniqueIndex('contact_suppressions_email_hash_key').on(t.emailHash)],
);

/** portfolio_sites (user, T-605). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const portfolioSites = pgTable(
  'portfolio_sites',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    hostname: text('hostname'), // S1 F
    theme: text('theme'), // S1
    publishedAt: timestamp('published_at', TZ), // S1
    publicFactIds: uuid('public_fact_ids').array(), // S1
    exportTarget: text('export_target'), // S1
    ...timestamps(),
  },
  (t) => [index('portfolio_sites_user_idx').on(t.userId)],
);

/**
 * interview_invitations (user, T-847). What an interview invitation's calendar part said: the
 * place, link, format and interviewers. One row per interview item, replaced by a later invitation
 * for the same event. Retention: 18 months, like the email it came from (email_events).
 */
export const interviewInvitations = pgTable(
  'interview_invitations',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    interviewItemId: uuid('interview_item_id')
      .notNull()
      .references(() => interviewItems.id, { onDelete: 'cascade' }), // S1
    icalUid: text('ical_uid').notNull(), // S2
    sequence: integer('sequence').default(0).notNull(), // S1
    endsAt: timestamp('ends_at', TZ), // S1
    timeZone: text('time_zone'), // S1
    location: text('location'), // S2
    meetingUrl: text('meeting_url'), // S2 U
    format: text('format'), // S1
    interviewers: text('interviewers').array(), // S2
    ...timestamps(),
  },
  (t) => [
    index('interview_invitations_item_idx').on(t.interviewItemId),
    uniqueIndex('interview_invitations_user_uid_key').on(t.userId, t.icalUid),
    check(
      'interview_invitations_format_ck',
      sql`${t.format} is null or ${t.format} in ('video', 'phone', 'onsite')`,
    ),
    check(
      'interview_invitations_interviewers_ck',
      sql`${t.interviewers} is null or cardinality(${t.interviewers}) <= 5`,
    ),
  ],
);
