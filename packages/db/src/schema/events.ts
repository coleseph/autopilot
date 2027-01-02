/**
 * Events for students, schools and employers (T-835 design, T-837 part 1). One `events` row
 * describes every kind (fair, information session, panel, coffee chats, meet-up); a kind switches
 * parts on and never has a table of its own. This first build carries every column and value the
 * design names, also those no screen uses yet, so no later item rewrites a row. Writes come with
 * T-836 (hosts) and T-837 part 2 (registering), through audited functions. Classes are in the T-005
 * register.
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { employerOrgs, employerUsers } from './employer.js';
import { users } from './identity.js';

const KINDS = sql`'fair', 'info_session', 'panel', 'coffee_chats', 'meetup'`;
const STATES = sql`'draft', 'checking', 'published', 'live', 'ended', 'reported', 'held', 'cancelled'`;

/** events (T-835 section 8). */
export const events = pgTable(
  'events',
  {
    id: pk(), // S1
    hostOrgId: uuid('host_org_id').references(() => employerOrgs.id), // S1; null means Autopilot hosts
    kind: text('kind').notNull(), // S0
    place: text('place').notNull(), // S0
    access: text('access').notNull().default('open'), // S0
    status: text('status').notNull().default('draft'), // S1
    title: text('title').notNull(), // S1 U
    text: text('text').notNull().default(''), // S1 U
    address: text('address'), // S1 U
    timeZone: text('time_zone').notNull(), // S0
    startsAt: timestamp('starts_at', TZ).notNull(), // S0
    endsAt: timestamp('ends_at', TZ).notNull(), // S0
    capacity: integer('capacity').notNull(), // S0
    slotMinutes: integer('slot_minutes').notNull().default(10), // S0
    bufferMinutes: integer('buffer_minutes').notNull().default(2), // S0
    bookingOpensAt: timestamp('booking_opens_at', TZ), // S0
    round2OpensAt: timestamp('round2_opens_at', TZ), // S0
    openToAllAt: timestamp('open_to_all_at', TZ), // S0
    listed: boolean('listed').notNull().default(false), // S0
    isTest: boolean('is_test').notNull().default(false), // S0
    createdBy: uuid('created_by').references(() => employerUsers.id), // S1; null when staff made it
    ...timestamps(),
  },
  (t) => [
    index('events_host_idx').on(t.hostOrgId, t.startsAt),
    index('events_public_idx')
      .on(t.startsAt)
      .where(sql`status in ('published', 'live') and listed`),
    index('events_created_by_idx').on(t.createdBy),
    check('events_kind_ck', sql`${t.kind} in (${KINDS})`),
    check('events_place_ck', sql`${t.place} in ('online', 'in_person', 'both')`),
    check('events_access_ck', sql`${t.access} in ('open', 'school_email', 'invitation')`),
    check('events_status_ck', sql`${t.status} in (${STATES})`),
    check('events_times_ck', sql`${t.endsAt} > ${t.startsAt}`),
    check('events_title_ck', sql`length(${t.title}) between 1 and 200`),
    check('events_text_ck', sql`length(${t.text}) <= 20000`),
    check(
      'events_capacity_ck',
      sql`${t.capacity} between 1 and (CASE ${t.kind}
        WHEN 'fair' THEN (CASE WHEN ${t.place} = 'online' THEN 400 ELSE 5000 END)
        WHEN 'coffee_chats' THEN 400
        ELSE (CASE WHEN ${t.place} = 'online' THEN 200 ELSE 1000 END) END)`,
    ),
    check(
      'events_grid_ck',
      sql`${t.slotMinutes} between 5 and 60 and ${t.bufferMinutes} between 0 and 30`,
    ),
    check(
      'events_address_ck',
      sql`${t.status} in ('draft', 'cancelled') or ${t.place} = 'online' or (${t.address} is not null and length(${t.address}) between 1 and 500)`,
    ),
    check(
      'events_rounds_ck',
      sql`(${t.bookingOpensAt} is null or ${t.round2OpensAt} is null or ${t.bookingOpensAt} <= ${t.round2OpensAt}) and (${t.round2OpensAt} is null or ${t.openToAllAt} is null or ${t.round2OpensAt} <= ${t.openToAllAt})`,
    ),
  ],
);

/** event_orgs: the organisations taking part, and co-hosts. */
export const eventOrgs = pgTable(
  'event_orgs',
  {
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id, { onDelete: 'cascade' }), // S1
    role: text('role').notNull(), // S1
    state: text('state').notNull().default('invited'), // S1
    ...timestamps(),
  },
  (t) => [
    primaryKey({ name: 'event_orgs_pk', columns: [t.eventId, t.orgId] }),
    index('event_orgs_org_idx').on(t.orgId),
    check('event_orgs_role_ck', sql`${t.role} in ('co_host', 'employer')`),
    check(
      'event_orgs_state_ck',
      sql`${t.state} in ('invited', 'accepted', 'declined', 'withdrawn', 'paused')`,
    ),
  ],
);

/** event_booths: one per participating employer. */
export const eventBooths = pgTable(
  'event_booths',
  {
    id: pk(), // S1
    eventId: uuid('event_id').notNull(), // S1
    orgId: uuid('org_id').notNull(), // S1
    text: text('text').notNull().default(''), // S1 U
    tableNumber: text('table_number'), // S1
    queueState: text('queue_state').notNull().default('closed'), // S1
    ...timestamps(),
  },
  (t) => [
    unique('event_booths_event_org_key').on(t.eventId, t.orgId),
    foreignKey({
      name: 'event_booths_event_org_fk',
      columns: [t.eventId, t.orgId],
      foreignColumns: [eventOrgs.eventId, eventOrgs.orgId],
    }).onDelete('cascade'),
    index('event_booths_org_idx').on(t.orgId),
    check('event_booths_text_ck', sql`length(${t.text}) <= 5000`),
    check('event_booths_table_ck', sql`${t.tableNumber} is null or length(${t.tableNumber}) <= 20`),
    check('event_booths_queue_ck', sql`${t.queueState} in ('closed', 'open', 'paused')`),
  ],
);

/** event_booth_jobs: the listed jobs a booth features. No foreign key across the T-965 wall. */
export const eventBoothJobs = pgTable(
  'event_booth_jobs',
  {
    boothId: uuid('booth_id')
      .notNull()
      .references(() => eventBooths.id, { onDelete: 'cascade' }), // S1
    jobId: uuid('job_id').notNull(), // S0
    createdAt: timestamp('created_at', TZ).notNull().defaultNow(), // S1
  },
  (t) => [primaryKey({ name: 'event_booth_jobs_pk', columns: [t.boothId, t.jobId] })],
);

/** event_registrations: a candidate's place at an event. Attendance is `checked_in_at`. */
export const eventRegistrations = pgTable(
  'event_registrations',
  {
    id: pk(), // S1
    eventId: uuid('event_id').notNull(), // S1; no foreign key across the T-965 wall
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    state: text('state').notNull().default('registered'), // S1
    checkedInAt: timestamp('checked_in_at', TZ), // S1
    codeRef: text('code_ref').notNull(), // S1
    deviceCheck: jsonb('device_check'), // S1
    remindersSent: text('reminders_sent')
      .array()
      .notNull()
      .default(sql`'{}'`), // S1
    ...timestamps(),
  },
  (t) => [
    unique('event_registrations_event_user_key').on(t.eventId, t.userId),
    uniqueIndex('event_registrations_code_key').on(t.eventId, t.codeRef),
    index('event_registrations_event_idx').on(t.eventId),
    index('event_registrations_user_idx').on(t.userId),
    check(
      'event_registrations_state_ck',
      sql`${t.state} in ('registered', 'waitlisted', 'cancelled')`,
    ),
    check('event_registrations_code_ck', sql`${t.codeRef} ~ '^[A-Za-z0-9_-]{8,32}$'`),
    check(
      'event_registrations_device_ck',
      sql`${t.deviceCheck} is null or (jsonb_typeof(${t.deviceCheck}) = 'object' and pg_column_size(${t.deviceCheck}) <= 1024)`,
    ),
  ],
);

/** event_slots: a booth's rep or a mentor, at a time. Definer-only: no role holds a grant. */
export const eventSlots = pgTable(
  'event_slots',
  {
    id: pk(), // S1
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }), // S1
    boothId: uuid('booth_id').references(() => eventBooths.id, { onDelete: 'cascade' }), // S1
    mentorId: uuid('mentor_id'), // S1; event_mentors comes with T-839
    repId: uuid('rep_id').references(() => employerUsers.id), // S1
    startsAt: timestamp('starts_at', TZ).notNull(), // S1
    state: text('state').notNull().default('open'), // S1
    ...timestamps(),
  },
  (t) => [
    index('event_slots_event_idx').on(t.eventId, t.startsAt),
    index('event_slots_booth_idx').on(t.boothId),
    index('event_slots_rep_idx').on(t.repId),
    check(
      'event_slots_owner_ck',
      sql`(${t.boothId} is not null)::int + (${t.mentorId} is not null)::int = 1`,
    ),
    check(
      'event_slots_state_ck',
      sql`${t.state} in ('open', 'booked', 'offered', 'closed', 'failed')`,
    ),
  ],
);

/** event_bookings: a candidate's slot. `joined_to` marks the second half of a longer talk. */
export const eventBookings = pgTable(
  'event_bookings',
  {
    id: pk(), // S1
    eventId: uuid('event_id').notNull(), // S1; no foreign key across the T-965 wall
    slotId: uuid('slot_id').notNull(), // S1; likewise
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    startsAt: timestamp('starts_at', TZ).notNull(), // S1
    state: text('state').notNull().default('booked'), // S1
    joinedTo: uuid('joined_to'), // S1
    firstName: text('first_name'), // S2 U; typed for a mentor chat only
    intro: text('intro'), // S2 U; typed for a mentor chat only
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'event_bookings_joined_fk',
      columns: [t.joinedTo],
      foreignColumns: [t.id],
    }).onDelete('cascade'),
    uniqueIndex('event_bookings_slot_key')
      .on(t.slotId)
      .where(sql`state = 'booked'`),
    uniqueIndex('event_bookings_user_time_key')
      .on(t.eventId, t.userId, t.startsAt)
      .where(sql`state = 'booked'`),
    index('event_bookings_event_idx').on(t.eventId),
    index('event_bookings_slot_idx').on(t.slotId),
    index('event_bookings_joined_idx').on(t.joinedTo),
    index('event_bookings_user_idx').on(t.userId),
    check('event_bookings_state_ck', sql`${t.state} in ('booked', 'cancelled', 'done', 'missed')`),
    check(
      'event_bookings_first_name_ck',
      sql`${t.firstName} is null or length(${t.firstName}) <= 80`,
    ),
    check('event_bookings_intro_ck', sql`${t.intro} is null or length(${t.intro}) <= 500`),
  ],
);

/**
 * event_waitlist: a person waiting for a place (T-835 4.2). `target_id` is the event, slot, mentor
 * slot or session seat that is full; `seq` is the order places are offered in. An offer lasts until
 * `offer_ends_at`. Writes only through the waitlist definers (T-837 part 3b); no foreign key to the
 * host side, across the T-965 wall.
 */
export const eventWaitlist = pgTable(
  'event_waitlist',
  {
    id: pk(), // S1
    eventId: uuid('event_id').notNull(), // S1; no foreign key across the T-965 wall
    targetKind: text('target_kind').notNull(), // S1
    targetId: uuid('target_id').notNull(), // S1; likewise
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    seq: bigint('seq', { mode: 'number' }).generatedAlwaysAsIdentity().notNull(), // S1
    state: text('state').notNull().default('waiting'), // S1
    offerEndsAt: timestamp('offer_ends_at', TZ), // S1
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('event_waitlist_live_key')
      .on(t.userId, t.targetId)
      .where(sql`state in ('waiting', 'offered')`),
    index('event_waitlist_queue_idx')
      .on(t.targetId, t.seq)
      .where(sql`state = 'waiting'`),
    index('event_waitlist_event_idx').on(t.eventId),
    index('event_waitlist_user_idx').on(t.userId),
    check(
      'event_waitlist_target_ck',
      sql`${t.targetKind} in ('event', 'slot', 'mentor_slot', 'seat')`,
    ),
    check(
      'event_waitlist_state_ck',
      sql`${t.state} in ('waiting', 'offered', 'taken', 'passed', 'left', 'expired')`,
    ),
    check(
      'event_waitlist_offer_ck',
      sql`(${t.state} = 'offered') = (${t.offerEndsAt} is not null)`,
    ),
  ],
);

/** event_sessions: talks, panels and tables. */
export const eventSessions = pgTable(
  'event_sessions',
  {
    id: pk(), // S1
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }), // S1
    type: text('type').notNull(), // S0
    title: text('title').notNull(), // S1 U
    startsAt: timestamp('starts_at', TZ).notNull(), // S0
    endsAt: timestamp('ends_at', TZ).notNull(), // S0
    room: text('room'), // S1 U
    capacity: integer('capacity').notNull(), // S0
    ...timestamps(),
  },
  (t) => [
    index('event_sessions_event_idx').on(t.eventId, t.startsAt),
    check('event_sessions_type_ck', sql`${t.type} in ('talk', 'panel', 'table')`),
    check('event_sessions_times_ck', sql`${t.endsAt} > ${t.startsAt}`),
    check('event_sessions_title_ck', sql`length(${t.title}) between 1 and 200`),
    check('event_sessions_room_ck', sql`${t.room} is null or length(${t.room}) <= 100`),
    check(
      'event_sessions_capacity_ck',
      sql`${t.capacity} between 1 and 1000 and (${t.type} <> 'table' or ${t.capacity} <= 6)`,
    ),
  ],
);
