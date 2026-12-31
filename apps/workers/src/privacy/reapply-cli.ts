#!/usr/bin/env tsx
/**
 * `pnpm privacy:reapply-deletions` (docs/runbooks/restore.md): run against a restored database
 * before it takes traffic, with the restore operator role's credentials.
 *
 *   DATABASE_URL                 restored database (worker connection)
 *   DELETION_LEDGER_BUCKET       deletion ledger bucket (required; --no-ledger only for local runs)
 *   S3_DOCUMENTS_BUCKET          buckets that hold visitors' files (T-863; required like the ledger,
 *   S3_QUARANTINE_BUCKET         --no-ledger skips them too)
 *   --source-database-url=URL    optional: another database whose completed deletions also count
 *
 * Prints counts and user ids only.
 */
import { S3Client } from '@aws-sdk/client-s3';
import { createDataAccess, createWrappedKeyStore, type DataAccess } from '@autopilot/db';
import { initTracing, withSystemTrace } from '@autopilot/observability';
import { createS3DeletionLedger } from './ledger.js';
import { createS3GuestFiles } from './object-eraser.js';
import { reapplyCompletedDeletions } from './reapply.js';

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};
const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') fail('DATABASE_URL is required');
const args = process.argv.slice(2);
const sourceArg = args.find((a) => a.startsWith('--source-database-url='));
const sourceUrl = sourceArg?.slice('--source-database-url='.length);
const noLedger = args.includes('--no-ledger');
const bucket = process.env['DELETION_LEDGER_BUCKET'];
if (!noLedger && (bucket === undefined || bucket === ''))
  fail('DELETION_LEDGER_BUCKET is required (the ledger is the primary source)');

const guestBuckets = [
  process.env['S3_DOCUMENTS_BUCKET'],
  process.env['S3_QUARANTINE_BUCKET'],
].filter((b): b is string => b !== undefined && b !== '');
if (!noLedger && guestBuckets.length < 2)
  fail('S3_DOCUMENTS_BUCKET and S3_QUARANTINE_BUCKET are required (visitor files are dropped)');

const data = createDataAccess({
  connectionString: url as string,
  max: 2,
  userRole: 'autopilot_worker',
});
const sourceData: DataAccess | undefined =
  sourceUrl === undefined || sourceUrl === ''
    ? undefined
    : createDataAccess({ connectionString: sourceUrl, max: 1, userRole: 'autopilot_worker' });
const store = createWrappedKeyStore(data);
const tracing = initTracing({ service: 'ops' });
try {
  const out = await withSystemTrace('deletion_ledger_reapply', () =>
    reapplyCompletedDeletions({
      data,
      keyring: { shred: (id) => store.destroy(id) },
      ledger: noLedger
        ? undefined
        : createS3DeletionLedger({ client: new S3Client({}), bucket: bucket as string }),
      sourceData,
      guestFiles: noLedger
        ? undefined
        : createS3GuestFiles({ client: new S3Client({}), buckets: guestBuckets }),
    }),
  );
  console.log(
    JSON.stringify({
      checked: out.checked,
      sources: out.sources,
      redeleted: out.redeleted.length,
      users: out.redeleted,
      rescheduled: out.rescheduled,
      guests: out.guests,
    }),
  );
} finally {
  await data.close();
  await tracing.shutdown().catch(() => undefined);
  await sourceData?.close();
}
