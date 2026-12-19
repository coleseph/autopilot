/**
 * `pnpm --filter @autopilot/db seed:titles [--onet-dir DIR] [--download]`
 * Without --onet-dir only the curated overlay and vocabularies are loaded.
 * Needs DATABASE_URL (migrator or worker role).
 */
import { parseArgs } from 'node:util';
import { createPool } from '../../client.js';
import { importTitleCatalog } from './import.js';
import { downloadOnet, readOnetDirectory } from './onet.js';

const { values } = parseArgs({
  options: { 'onet-dir': { type: 'string' }, download: { type: 'boolean' } },
});
const url = process.env['DATABASE_URL'];
if (url === undefined) throw new Error('DATABASE_URL is not set');
const dir = values['onet-dir'];
if (values.download === true) {
  if (dir === undefined) throw new Error('--download needs --onet-dir');
  await downloadOnet(dir);
}
const onet = dir === undefined ? [] : await readOnetDirectory(dir);
const pool = createPool({ connectionString: url, max: 2, applicationName: 'seed-titles' });
try {
  console.log(JSON.stringify(await importTitleCatalog(pool, onet)));
} finally {
  await pool.end();
}
