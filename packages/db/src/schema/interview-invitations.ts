/** Domain: coach, interview invitations (T-847). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { TZ, pk, timestamps } from './columns.js';
import { interviewItems } from './coach.js';
import { users } from './identity.js';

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
    organizerHash: text('organizer_hash'), // S1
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
