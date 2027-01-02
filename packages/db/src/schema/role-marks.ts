/**
 * A person's own marks on job roles (T-962): saved for later, or hidden from their search results.
 * The mark stays on the role the person acted on (T-961 D2). `user_role_marks` holds no text the
 * person wrote, only the role id and the kind.
 */
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { TZ, pk } from './columns.js';
import { users } from './identity.js';
import { jobRoles } from './job-roles.js';

/** user_role_marks (user, T-962). Retention: until the user removes the mark or the account (crypto-shred, D-16). */
export const userRoleMarks = pgTable(
  'user_role_marks',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    roleId: uuid('role_id')
      .notNull()
      .references(() => jobRoles.id, { onDelete: 'cascade' }), // S0
    kind: text('kind').notNull(), // S1
    createdAt: timestamp('created_at', TZ).defaultNow().notNull(), // S1
  },
  (t) => [
    uniqueIndex('user_role_marks_user_role_kind_key').on(t.userId, t.roleId, t.kind),
    index('user_role_marks_role_idx').on(t.roleId),
    // The search anti-join: the hidden roles of one person.
    index('user_role_marks_hidden_idx')
      .on(t.userId, t.roleId)
      .where(sql`kind = 'hidden'`),
    check('user_role_marks_kind_ck', sql`${t.kind} in ('saved', 'hidden')`),
  ],
);
