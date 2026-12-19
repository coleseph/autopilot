/** Domain: storage (doc 04 section 3). Classes from docs/security/register/classification.py. */
import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { pk, timestamps } from './columns.js';
import { users } from './identity.js';

/** files (user, T-109). Retention: with the owning record. */
export const files = pgTable(
  'files',
  {
    id: pk(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }), // S1
    purpose: text('purpose').notNull(), // S1
    objectKey: text('object_key').notNull(), // S2 P
    originalFilename: text('original_filename'), // S2 U
    mimeSniffed: text('mime_sniffed'), // S1
    sizeBytes: bigint('size_bytes', { mode: 'number' }), // S1
    sha256: text('sha256').notNull(), // S1
    scanStatus: text('scan_status'), // S1
    scanEngineVersion: text('scan_engine_version'), // S1
    dekEncrypted: boolean('dek_encrypted').default(false).notNull(), // S1
    ...timestamps(),
  },
  (t) => [
    index('files_user_idx').on(t.userId),
    check(
      'files_purpose_ck',
      sql`${t.purpose} in ('resume', 'writing_sample', 'audio', 'artifact', 'trace', 'export')`,
    ),
    check('files_scan_status_ck', sql`${t.scanStatus} in ('pending', 'clean', 'quarantined')`),
  ],
);
