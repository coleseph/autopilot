#!/usr/bin/env tsx
/**
 * `pnpm ops:seed-directory <file>` (T-951): imports the company directory file (JSON or CSV) into the
 * board registry. Run it with the worker connection; it is safe to run again (nothing already
 * stored is added twice).
 *
 *   DATABASE_URL   database (worker connection)
 *
 * Prints counts and the directory's attribution line.
 */
import { readFileSync } from 'node:fs';
import { createDataAccess } from '@autopilot/db';
import { initTracing, withSystemTrace } from '@autopilot/observability';
import { runDirectorySeed } from './index.js';

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};
const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') fail('DATABASE_URL is required');
const file = process.argv[2];
if (file === undefined || process.argv.length !== 3) fail('usage: ops:seed-directory <file>');

const data = createDataAccess({
  connectionString: url as string,
  max: 1,
  userRole: 'autopilot_worker',
});
const tracing = initTracing({ service: 'ops' });
try {
  const text = readFileSync(file as string, 'utf8');
  const out = await withSystemTrace('ops_script', () => runDirectorySeed(data, text));
  console.log(JSON.stringify(out));
} finally {
  await data.close();
  await tracing.shutdown().catch(() => undefined);
}
