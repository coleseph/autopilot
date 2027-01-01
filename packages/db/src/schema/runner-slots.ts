import { sql } from 'drizzle-orm';
import {
  check,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const TZ = { withTimezone: true } as const;

/**
 * auto_runner_slots (system, T-759). Retention: kept. One row is one place for a runner attempt on
 * one hiring system; the rows are seeded by the migration and never inserted or deleted.
 */
export const autoRunnerSlots = pgTable(
  'auto_runner_slots',
  {
    vendor: text('vendor').notNull(), // S0
    slot: smallint('slot').notNull(), // S0
    attemptId: uuid('attempt_id'), // S1
    heldUntil: timestamp('held_until', TZ), // S0
  },
  (t) => [
    primaryKey({ name: 'auto_runner_slots_pk', columns: [t.vendor, t.slot] }),
    uniqueIndex('auto_runner_slots_attempt_key')
      .on(t.attemptId)
      .where(sql`attempt_id is not null`),
    check('auto_runner_slots_vendor_ck', sql`${t.vendor} in ('greenhouse', 'lever', 'ashby')`),
    check('auto_runner_slots_slot_ck', sql`${t.slot} between 1 and 25`),
    check('auto_runner_slots_held_ck', sql`(${t.attemptId} is null) = (${t.heldUntil} is null)`),
  ],
);
