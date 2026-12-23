/** Domain: identity (doc 04 section 3). Classes from docs/security/register/classification.py. */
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
import { TZ, hmac, pk, timestamps, wrappedKey } from './columns.js';

/** users (user, T-101). Retention: until the user deletes it or the account (crypto-shred, D-16). Contact fields are fill-plan inputs; tailoring prompts use placeholders, not values. */
export const users = pgTable(
  'users',
  {
    id: pk(),
    workosUserId: text('workos_user_id').notNull(), // S2 N
    email: text('email').notNull(), // S2 N
    emailVerifiedAt: timestamp('email_verified_at', TZ), // S1
    displayName: text('display_name'), // S2 N
    legalName: text('legal_name'), // S2 N
    phone: text('phone'), // S2 N
    wrappedDek: wrappedKey('wrapped_dek'), // S2 K
    dekVersion: integer('dek_version').default(1).notNull(), // S1
    plusTag: text('plus_tag').default('jobs').notNull(), // S1
    status: text('status').notNull().default('active'), // S1
    /** Set while a provider-reported identity link awaits the user's confirmation (T-103, TM-AUT-02). */
    authLinkPending: boolean('auth_link_pending').notNull().default(false), // S1
    deletedAt: timestamp('deleted_at', TZ), // S1
    lastActiveAt: timestamp('last_active_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('users_workos_user_id_key').on(t.workosUserId),
    uniqueIndex('users_email_key').on(t.email),
    check('users_status_ck', sql`${t.status} in ('active', 'disabled', 'pending_deletion')`),
  ],
);

/** user_settings (user, T-101). Retention: until the user deletes it or the account (crypto-shred, D-16). */
export const userSettings = pgTable(
  'user_settings',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    timezone: text('timezone'), // S1
    locale: text('locale'), // S1
    notificationPrefs: jsonb('notification_prefs'), // S1
    quietHours: jsonb('quiet_hours'), // S1
    defaultAutonomy: text('default_autonomy'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('user_settings_user_key').on(t.userId),
    check(
      'user_settings_default_autonomy_ck',
      sql`${t.defaultAutonomy} in ('manual', 'one_tap', 'auto')`,
    ),
  ],
);

/** extension_pairings (user, T-103). Retention: 90 days after revoke or expiry. */
export const extensionPairings = pgTable(
  'extension_pairings',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    tokenHash: hmac('token_hash').notNull(), // S2 H
    refreshFamilyId: text('refresh_family_id'), // S1
    /** Groups every refresh-token row of one paired device (T-103). */
    pairingId: uuid('pairing_id'), // S1
    /** Set when this refresh token is rotated; presenting it again is reuse (T-103). */
    usedAt: timestamp('used_at', TZ), // S1
    deviceLabel: text('device_label'), // S2
    /** Random id of one extension install, sent at pairing; lets a re-pair replace the old pairing (T-726, D-24). Not a secret. */
    installationId: uuid('installation_id'), // S1
    audience: text('audience').notNull(), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    revokedAt: timestamp('revoked_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    index('extension_pairings_user_idx').on(t.userId),
    index('extension_pairings_family_idx').on(t.refreshFamilyId),
    index('extension_pairings_installation_idx').on(t.userId, t.installationId),
    uniqueIndex('extension_pairings_token_hash_key').on(t.tokenHash),
  ],
);

/** consents (user, T-210). Retention: life of account + 3 years (legal proof), then deleted. Append-only (new row per change). */
export const consents = pgTable(
  'consents',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    purpose: text('purpose').notNull(), // S1
    policyVersion: text('policy_version').notNull(), // S1
    granted: boolean('granted').notNull(), // S1
    grantedAt: timestamp('granted_at', TZ), // S1
    revokedAt: timestamp('revoked_at', TZ), // S1
    source: text('source'), // S1
    ipHash: hmac('ip_hash'), // S2 H
    ...timestamps(),
  },
  (t) => [
    index('consents_user_idx').on(t.userId),
    check(
      'consents_purpose_ck',
      sql`${t.purpose} in ('tos', 'privacy', 'gmail', 'voice_audio', 'llm_processing', 'agent_sending', 'auto_lane')`,
    ),
    check('consents_source_ck', sql`${t.source} in ('onboarding', 'settings', 'oauth')`),
  ],
);
