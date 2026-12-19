#!/usr/bin/env tsx
/**
 * `pnpm privacy:reapply-deletions` (docs/runbooks/restore.md): run against a restored database
 * before it takes traffic. Needs DATABASE_URL for the worker connection; prints counts and user
 * ids only.
 */
import { createDataAccess, createWrappedKeyStore } from '@autopilot/db';
import { reapplyCompletedDeletions } from './reapply.js';

const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') {
  console.error('DATABASE_URL is required');
  process.exit(2);
}
const data = createDataAccess({ connectionString: url, max: 2 });
const store = createWrappedKeyStore(data);
try {
  const out = await reapplyCompletedDeletions({
    data,
    keyring: { shred: (id) => store.destroy(id) },
  });
  console.log(
    JSON.stringify({ checked: out.checked, redeleted: out.redeleted.length, users: out.redeleted }),
  );
} finally {
  await data.close();
}
