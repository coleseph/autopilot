/**
 * A person's press of Send in our app (T-1011, ADR-0042). One row is one press: one application,
 * at one version, for one route. The version is what was on the screen: the draft version, the
 * stored form, the fingerprint of every input the fill reads (`inputs_hash`, the same digest as
 * `applications.approval_inputs`) and the statements the person agreed to, word for word.
 *
 * A press is `pending` until the runner takes it (`consumed`, with the attempt) or something it
 * covers changes (`void`). At most one press of an application is pending and at most one is ever
 * consumed, so a press cannot send the same application twice.
 */
import { sql } from 'drizzle-orm';
import {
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
import { applications, autoAttempts, formSchemas } from './applying.js';
import { TZ, hmac, pk, timestamps } from './columns.js';
import { users } from './identity.js';

/** send_presses (user, T-1011). Retention: with the application and the account (crypto-shred, D-16). */
export const sendPresses = pgTable(
  'send_presses',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }), // S1
    route: text('route').notNull(), // S0
    client: text('client').notNull(), // S0
    draftVersion: integer('draft_version').notNull(), // S1
    formSchemaId: uuid('form_schema_id')
      .notNull()
      .references(() => formSchemas.id, { onDelete: 'restrict' }), // S0
    inputsHash: hmac('inputs_hash').notNull(), // S1 H
    viewHash: hmac('view_hash').notNull(), // S1 H
    statements: jsonb('statements')
      .notNull()
      .default(sql`'[]'::jsonb`), // S1 UF: the employer's words
    status: text('status').notNull().default('pending'), // S1
    voidReason: text('void_reason'), // S1
    attemptId: uuid('attempt_id').references(() => autoAttempts.id, { onDelete: 'set null' }), // S1
    pressedAt: timestamp('pressed_at', TZ).notNull().defaultNow(), // S1
    settledAt: timestamp('settled_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('send_presses_pending_key')
      .on(t.applicationId)
      .where(sql`status = 'pending'`),
    uniqueIndex('send_presses_consumed_key')
      .on(t.applicationId)
      .where(sql`status = 'consumed'`),
    index('send_presses_user_idx').on(t.userId),
    index('send_presses_application_idx').on(t.applicationId),
    index('send_presses_form_schema_idx').on(t.formSchemaId),
    index('send_presses_attempt_idx').on(t.attemptId),
    check('send_presses_route_ck', sql`${t.route} = 'runner'`),
    check('send_presses_client_ck', sql`${t.client} in ('web', 'mobile')`),
    check('send_presses_version_ck', sql`${t.draftVersion} > 0`),
    check(
      'send_presses_hashes_ck',
      sql`octet_length(${t.inputsHash}) = 32 and octet_length(${t.viewHash}) = 32`,
    ),
    check(
      'send_presses_statements_ck',
      sql`jsonb_typeof(${t.statements}) = 'array' and jsonb_array_length(${t.statements}) <= 20`,
    ),
    check('send_presses_status_ck', sql`${t.status} in ('pending', 'consumed', 'void')`),
    check(
      'send_presses_void_reason_ck',
      sql`${t.voidReason} in ('revised', 'form_changed', 'switch_closed', 'withdrawn')`,
    ),
    check(
      'send_presses_settled_ck',
      sql`(${t.status} = 'pending' and ${t.settledAt} is null and ${t.voidReason} is null and ${t.attemptId} is null)
        or (${t.status} = 'consumed' and ${t.settledAt} is not null and ${t.voidReason} is null and ${t.attemptId} is not null)
        or (${t.status} = 'void' and ${t.settledAt} is not null and ${t.voidReason} is not null)`,
    ),
  ],
);
