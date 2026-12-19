/** Domain: profiles (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, ciphertext, pk, timestamps } from './columns.js';
import { questionIntents, seniorityLevels, titleCatalog } from './catalog.js';
import { users } from './identity.js';

/** profiles (user, T-202). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const profiles = pgTable(
  'profiles',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    name: text('name').notNull(), // S1 F
    isDefault: boolean('is_default').default(false).notNull(), // S1
    autonomy: text('autonomy'), // S1
    dailyCap: integer('daily_cap'), // S1
    weeklyCap: integer('weekly_cap'), // S1
    fitThreshold: doublePrecision('fit_threshold'), // S1
    contactEmailOverride: text('contact_email_override'), // S2 N
    archivedAt: timestamp('archived_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('profiles_user_idx').on(t.userId),
    check('profiles_autonomy_ck', sql`${t.autonomy} in ('manual', 'one_tap', 'auto')`),
  ],
);

/** profile_titles (user, T-202). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const profileTitles = pgTable(
  'profile_titles',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    titleId: uuid('title_id').references(() => titleCatalog.id), // S1
    seniorityLevelId: uuid('seniority_level_id').references(() => seniorityLevels.id), // S1
    priority: integer('priority'), // S1
    ...timestamps(),
  },
  (t) => [index('profile_titles_user_idx').on(t.userId)],
);

/** profile_preferences (user, T-204). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const profilePreferences = pgTable(
  'profile_preferences',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    compFloor: integer('comp_floor'), // S2
    compTarget: integer('comp_target'), // S2
    compCurrency: text('comp_currency'), // S1
    compBasis: text('comp_basis'), // S1
    locations: jsonb('locations'), // S2
    homeGeo: jsonb('home_geo'), // S2 N
    workModes: text('work_modes').array(), // S1
    relocationOk: boolean('relocation_ok'), // S2
    companySizes: text('company_sizes').array(), // S1
    industries: text('industries').array(), // S1
    excludedCompanyIds: uuid('excluded_company_ids').array(), // S1
    visaSponsorshipNeeded: boolean('visa_sponsorship_needed'), // S2
    startDate: date('start_date'), // S1
    ...timestamps(),
  },
  (t) => [
    index('profile_preferences_user_idx').on(t.userId),
    check('profile_preferences_comp_basis_ck', sql`${t.compBasis} in ('base', 'total')`),
  ],
);

/** profile_resume_variants (user, T-202). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const profileResumeVariants = pgTable(
  'profile_resume_variants',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    fileId: uuid('file_id'), // S2 P
    label: text('label').notNull(), // S1 F
    isPrimary: boolean('is_primary').default(false).notNull(), // S1
    ...timestamps(),
  },
  (t) => [index('profile_resume_variants_user_idx').on(t.userId)],
);

/** profile_answer_overrides (user, T-202). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const profileAnswerOverrides = pgTable(
  'profile_answer_overrides',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    profileId: uuid('profile_id').references(() => profiles.id, { onDelete: 'cascade' }), // S1
    intentId: uuid('intent_id').references(() => questionIntents.id), // S0
    value: text('value'), // S2
    encValue: ciphertext('enc_value'), // S3 EN
    confirmedAt: timestamp('confirmed_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('profile_answer_overrides_user_idx').on(t.userId),
    uniqueIndex('profile_answer_overrides_profile_intent_key').on(t.profileId, t.intentId),
    check(
      'profile_answer_overrides_one_value_ck',
      sql`num_nonnulls(${t.value}, ${t.encValue}) <= 1`,
    ),
  ],
);
