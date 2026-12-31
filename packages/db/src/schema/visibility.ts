/**
 * Candidate visibility (T-975, docs/design/T-975.md, migration 0117). Off by default. A candidate who
 * opts in shares a coarse card that carries no user id. The candidate-side tables are owned by the
 * candidate (RLS on user_id); the card tables hold no user id and no role has a grant on them, so a card is
 * written and read only by SECURITY DEFINER functions (see table-owners.ts).
 */
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  boolean,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { companies } from './discovery.js';
import { users } from './identity.js';

/** candidate_visibility (user, T-975). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const candidateVisibility = pgTable(
  'candidate_visibility',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    status: text('status').notNull().default('withdrawn'), // S1
    chosenFacts: jsonb('chosen_facts').notNull(), // S1
    optedInAt: timestamp('opted_in_at', TZ), // S1
    expiresAt: timestamp('expires_at', TZ), // S1
    withdrawnAt: timestamp('withdrawn_at', TZ), // S1
    cardId: uuid('card_id'), // S1
    remindersSent: integer('reminders_sent').notNull().default(0), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('candidate_visibility_user_key').on(t.userId),
    uniqueIndex('candidate_visibility_card_key').on(t.cardId),
    index('candidate_visibility_expiry_idx')
      .on(t.expiresAt)
      .where(sql`status = 'active'`),
    check('candidate_visibility_status_ck', sql`${t.status} in ('active', 'expired', 'withdrawn')`),
  ],
);

/** candidate_visibility_blocks (user, T-975). Companies whose members never see the candidate. */
export const candidateVisibilityBlocks = pgTable(
  'candidate_visibility_blocks',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }), // S1
    source: text('source').notNull(), // S1
    createdAt: timestamp('created_at', TZ).notNull().defaultNow(), // S1
  },
  (t) => [
    unique('candidate_visibility_blocks_user_company_key').on(t.userId, t.companyId),
    index('candidate_visibility_blocks_company_idx').on(t.companyId),
    check(
      'candidate_visibility_blocks_source_ck',
      sql`${t.source} in ('current_job', 'past_job', 'added')`,
    ),
  ],
);

/** shared_candidate_cards (shared, T-975). No user id; rows exist only for active opt-ins. */
export const sharedCandidateCards = pgTable(
  'shared_candidate_cards',
  {
    cardId: uuid('card_id').primaryKey().notNull(), // S1
    /** No foreign key: the shared side keeps no key into the candidate side (T-965 AC 4). */
    roleFamilyId: uuid('role_family_id').notNull(), // S0
    levelBand: text('level_band').notNull(), // S0
    skillKeys: text('skill_keys')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`), // S1
    regionCode: text('region_code'), // S1
    workModes: text('work_modes')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`), // S1
    relocationOk: boolean('relocation_ok'), // S1
    activeThisMonth: boolean('active_this_month'), // S1
    visible: boolean('visible').notNull().default(false), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    blockedCompanyIds: uuid('blocked_company_ids')
      .array()
      .notNull()
      .default(sql`'{}'::uuid[]`), // S1
    blockedDomains: text('blocked_domains')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`), // S1
    builtAt: timestamp('built_at', TZ).notNull().defaultNow(), // S1
  },
  (t) => [
    index('shared_candidate_cards_group_idx').on(t.roleFamilyId, t.levelBand, t.regionCode),
    index('shared_candidate_cards_skills_idx').using('gin', t.skillKeys),
    index('shared_candidate_cards_modes_idx').using('gin', t.workModes),
    index('shared_candidate_cards_blocked_idx').using('gin', t.blockedCompanyIds),
    index('shared_candidate_cards_domains_idx').using('gin', t.blockedDomains),
    index('shared_candidate_cards_expiry_idx').on(t.expiresAt),
    check(
      'shared_candidate_cards_band_ck',
      sql`${t.levelBand} in ('entry', 'mid', 'senior', 'staff_plus')`,
    ),
    check('shared_candidate_cards_skills_ck', sql`cardinality(${t.skillKeys}) <= 5`),
  ],
);

/** shared_candidate_card_stats (system, T-975). Counts only; refreshed every 15 minutes. */
export const sharedCandidateCardStats = pgTable(
  'shared_candidate_card_stats',
  {
    roleFamilyId: uuid('role_family_id').notNull(), // S0
    levelBand: text('level_band').notNull(), // S0
    regionCode: text('region_code').notNull(), // S0
    cardCount: integer('card_count').notNull(), // S0
    refreshedAt: timestamp('refreshed_at', TZ).notNull().defaultNow(), // S0
  },
  (t) => [
    primaryKey({
      columns: [t.roleFamilyId, t.levelBand, t.regionCode],
      name: 'shared_candidate_card_stats_pk',
    }),
  ],
);
