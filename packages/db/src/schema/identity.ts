/** Domain: identity (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, hmac, pk, timestamps, wrappedKey } from './columns.js';

/** The public half of a device's P-256 key, as a JWK (RFC 7517). Never holds `d`. */
export interface DevicePublicJwk {
  readonly kty: 'EC';
  readonly crv: 'P-256';
  readonly x: string;
  readonly y: string;
}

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
    /** AI consent (T-924): `granted` or `declined`; null means never asked. History is in audit_events. */
    aiConsent: text('ai_consent'), // S1
    aiConsentVersion: smallint('ai_consent_version'), // S1
    aiConsentAt: timestamp('ai_consent_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('users_workos_user_id_key').on(t.workosUserId),
    uniqueIndex('users_email_key').on(t.email),
    check('users_status_ck', sql`${t.status} in ('active', 'disabled', 'pending_deletion')`),
    check(
      'users_ai_consent_ck',
      sql`(${t.aiConsent} is null and ${t.aiConsentVersion} is null and ${t.aiConsentAt} is null) or (${t.aiConsent} in ('granted', 'declined') and ${t.aiConsentVersion} >= 1 and ${t.aiConsentAt} is not null)`,
    ),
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
    /** Which address forms get for employers' replies (T-1014); null is the plain one. */
    replyAddress: text('reply_address').$type<'application' | 'forwarding'>(), // S1
    /** T-1016: a rejection that is sure enough waits for the summary, or is forwarded like any other mail. */
    rejectionMail: text('rejection_mail')
      .$type<'forward' | 'summary'>()
      .notNull()
      .default('forward'), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('user_settings_user_key').on(t.userId),
    check('user_settings_rejection_mail_ck', sql`${t.rejectionMail} in ('forward', 'summary')`),
    check(
      'user_settings_default_autonomy_ck',
      sql`${t.defaultAutonomy} in ('manual', 'one_tap', 'auto')`,
    ),
    check(
      'user_settings_reply_address_ck',
      sql`${t.replyAddress} in ('application', 'forwarding')`,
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
    /** 'extension' or 'mobile' (T-901). */
    audience: text('audience').notNull(), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    revokedAt: timestamp('revoked_at', TZ), // S1
    /** Public P-256 JWK of the phone's non-exportable key; every mobile refresh carries a proof it signed (T-901 T2b). */
    devicePublicJwk: jsonb('device_public_jwk').$type<DevicePublicJwk>(), // S2
    /** RFC 7638 thumbprint of devicePublicJwk. */
    deviceKeyThumbprint: text('device_key_thumbprint'), // S2
    /** 'ios' or 'android' for a phone paired with a build that says so (T-931); the OS only, no model or version. Client-asserted: a display label only, never an input to authorization, rate limits or push routing (push routes by the token's provider). */
    platform: text('platform'), // S1
    ...timestamps(),
  },
  (t) => [
    check(
      'extension_pairings_mobile_key_ck',
      sql`(${t.audience} = 'mobile') = (${t.devicePublicJwk} IS NOT NULL AND ${t.deviceKeyThumbprint} IS NOT NULL)`,
    ),
    check(
      'extension_pairings_public_jwk_ck',
      sql`${t.devicePublicJwk} IS NULL OR NOT (${t.devicePublicJwk} ? 'd')`,
    ),
    check(
      'extension_pairings_platform_ck',
      sql`${t.platform} IS NULL OR (${t.audience} = 'mobile' AND ${t.platform} IN ('ios', 'android'))`,
    ),
    index('extension_pairings_user_idx').on(t.userId),
    index('extension_pairings_family_idx').on(t.refreshFamilyId),
    index('extension_pairings_installation_idx').on(t.userId, t.installationId),
    uniqueIndex('extension_pairings_token_hash_key').on(t.tokenHash),
  ],
);

/**
 * known_devices (user, T-510 CO-21, docs/design/T-510-new-device.md). Retention: 400 days after last
 * seen. One row per browser the user has signed in from: `device_hash` is HMAC(K_device, user id and
 * the `__Host-ap_device` cookie id), never the id itself. `notified_at` is NULL while a new-device
 * notice for the row is suppressed by the hourly cap.
 */
export const knownDevices = pgTable(
  'known_devices',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    deviceHash: hmac('device_hash').notNull(), // S1 H
    firstSeenAt: timestamp('first_seen_at', TZ).notNull(), // S1
    lastSeenAt: timestamp('last_seen_at', TZ).notNull(), // S1
    notifiedAt: timestamp('notified_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('known_devices_user_device_key').on(t.userId, t.deviceHash),
    index('known_devices_user_seen_idx').on(t.userId, t.lastSeenAt),
    check('known_devices_hash_len_ck', sql`octet_length(${t.deviceHash}) = 32`),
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

/** invites (T-991). One sign-up code; only its keyed hash is stored. */
export const invites = pgTable(
  'invites',
  {
    id: pk(),
    codeHash: hmac('code_hash').notNull(), // S2 H
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }), // S1
    staffId: uuid('staff_id'), // S1: the operator, for a code made on the admin page
    createdAt: timestamp('created_at', TZ).notNull().defaultNow(), // S1
    expiresAt: timestamp('expires_at', TZ).notNull(), // S1
    usedAt: timestamp('used_at', TZ), // S1
    usedBy: uuid('used_by').references(() => users.id, { onDelete: 'set null' }), // S1
    cancelledAt: timestamp('cancelled_at', TZ), // S1
  },
  (t) => [
    uniqueIndex('invites_code_hash_key').on(t.codeHash),
    index('invites_created_by_idx').on(t.createdBy),
    index('invites_used_by_idx').on(t.usedBy),
  ],
);
