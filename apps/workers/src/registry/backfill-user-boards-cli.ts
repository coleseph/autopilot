#!/usr/bin/env tsx
/**
 * `pnpm ops:backfill-user-boards` (T-894 D8): corrects the user-added boards written before the
 * change. Run it with the worker connection; it is safe to run again and does not use the network.
 *
 *   DATABASE_URL   database (worker connection)
 *
 * Prints how many boards it corrected and how many still need a look.
 */
import { createDataAccess } from '@autopilot/db';
import { initTracing, withSystemTrace } from '@autopilot/observability';
import { runUserBoardBackfill } from './index.js';

const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') {
  console.error('DATABASE_URL is required');
  process.exit(2);
}
const data = createDataAccess({
  connectionString: url,
  max: 1,
  userRole: 'autopilot_worker',
});
const tracing = initTracing({ service: 'ops' });
try {
  const out = await withSystemTrace('ops_script', () => runUserBoardBackfill(data));
  console.log(JSON.stringify(out));
} finally {
  await data.close();
  await tracing.shutdown().catch(() => undefined);
}
