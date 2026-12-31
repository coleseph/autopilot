#!/usr/bin/env tsx
/**
 * `pnpm ops:backfill-user-boards` (T-894 D8): corrects the user-added boards written before the
 * change. Run it with the worker connection; it is safe to run again and does not use the network.
 *
 *   DATABASE_URL   database (worker connection)
 *
 * Prints how many boards it corrected and how many still need a look.
 */
import { initTracing } from '@autopilot/observability';
import { runUserBoardBackfillCommand } from './index.js';

const tracing = initTracing({ service: 'ops' });
const code = await runUserBoardBackfillCommand(process.env['DATABASE_URL'], console.log);
await tracing.shutdown().catch(() => undefined);
process.exit(code);
