/**
 * What an employer receives in the app and the candidate's record of it (T-969,
 * docs/design/T-969.md section 5). Both tables are written only by the functions of
 * packages/db/src/in-app-delivery.ts.
 */
import { sql } from 'drizzle-orm';
import {
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { applications } from './applying.js';
import { TZ, ciphertext, pk, timestamps, wrappedKey } from './columns.js';
import { employerFormVersions, employerJobs } from './employer-jobs.js';
import { employerOrgs, employerUsers } from './employer.js';
import { users } from './identity.js';

/**
 * shared_applications (shared, T-969). Retention: the content until withdrawal and one year after it
 * was received, then its key and files are deleted. No role holds a grant. The id is random (v4), so it
 * does not tell when the application was sent. Only the candidate's receipt says which application it is.
 */
export const sharedApplications = pgTable(
  'shared_applications',
  {
    id: uuid('id').primaryKey().notNull(), // S1
    orgId: uuid('org_id').notNull(), // S1
    jobId: uuid('job_id').notNull(), // S1
    formVersionId: uuid('form_version_id').notNull(), // S1
    shareState: text('share_state').notNull().default('shared'), // S1
    candidateName: text('candidate_name').notNull(), // S2
    receivedOn: date('received_on').notNull(), // S1
    holdUntil: date('hold_until').notNull(), // S1
    withdrawnAt: timestamp('withdrawn_at', TZ), // S1
    encPayload: ciphertext('enc_payload'), // S2 E
    payloadDigest: text('payload_digest'), // S1
    wrappedKey: wrappedKey('wrapped_key'), // S2
    fileKeys: jsonb('file_keys')
      .notNull()
      .default(sql`'[]'::jsonb`), // S1
    ...timestamps(),
  },
  (t) => [
    foreignKey({
      name: 'shared_applications_job_fk',
      columns: [t.jobId, t.orgId],
      foreignColumns: [employerJobs.id, employerJobs.orgId],
    }),
    foreignKey({
      name: 'shared_applications_form_fk',
      columns: [t.formVersionId, t.jobId],
      foreignColumns: [employerFormVersions.id, employerFormVersions.jobId],
    }),
    index('shared_applications_job_idx').on(t.jobId, t.orgId, t.receivedOn, t.id),
    index('shared_applications_form_idx').on(t.formVersionId, t.jobId),
    index('shared_applications_hold_idx')
      .on(t.holdUntil)
      .where(sql`${t.shareState} = 'withdrawn'`),
  ],
);

/** application_receipts (user, T-969). Retention: until the user deletes it or the account. Deleting it closes the employer's copy. */
export const applicationReceipts = pgTable(
  'application_receipts',
  {
    id: pk(), // S1
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    applicationId: uuid('application_id')
      .notNull()
      .references(() => applications.id, { onDelete: 'cascade' }), // S1
    copyId: uuid('copy_id').notNull(), // S1
    orgName: text('org_name').notNull(), // S1
    jobTitle: text('job_title').notNull(), // S1
    sentAt: timestamp('sent_at', TZ).notNull().defaultNow(), // S1
    withdrawnAt: timestamp('withdrawn_at', TZ), // S1
    payloadDigest: text('payload_digest').notNull(), // S1
    /** Field labels and file names, never a value. */
    sharedFields: jsonb('shared_fields').notNull(), // S1 UF
    draftVersion: integer('draft_version').notNull(), // S1
    validatorVersion: text('validator_version').notNull(), // S1
    actor: text('actor').notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    unique('application_receipts_application_key').on(t.applicationId),
    unique('application_receipts_copy_key').on(t.copyId),
    index('application_receipts_user_idx').on(t.userId),
  ],
);

/**
 * employer_application_stages (employer, T-969). The stage an organisation gave an application it
 * received; written only by employer_set_stage. Retention: kept with the copy's name and dates.
 */
export const employerApplicationStages = pgTable(
  'employer_application_stages',
  {
    copyId: uuid('copy_id')
      .primaryKey()
      .notNull()
      .references(() => sharedApplications.id), // S1
    orgId: uuid('org_id')
      .notNull()
      .references(() => employerOrgs.id), // S1
    stage: text('stage').notNull(), // S1
    changes: integer('changes').notNull().default(1), // S1
    changedBy: uuid('changed_by')
      .notNull()
      .references(() => employerUsers.id), // S1
    ...timestamps(),
  },
  (t) => [
    index('employer_application_stages_org_idx').on(t.orgId),
    index('employer_application_stages_changed_by_idx').on(t.changedBy),
  ],
);
