/**
 * `pnpm --filter @autopilot/db seed:geo --file cities15000.txt`
 * Loads GeoNames cities15000 (CC BY 4.0, https://download.geonames.org/export/dump/) into
 * geo_places. The file is fetched once and kept in S3 (docs/runbooks/job-enrichment.md); pass its
 * local path here. Needs DATABASE_URL (migrator or worker role).
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createPool } from '../../client.js';
import { parseGeoNames, seedGeoPlaces } from '../../geo.js';

const { values } = parseArgs({ options: { file: { type: 'string' } } });
const url = process.env['DATABASE_URL'];
if (url === undefined) throw new Error('DATABASE_URL is not set');
if (values.file === undefined) throw new Error('--file is required');
const rows = parseGeoNames(readFileSync(values.file, 'utf8'));
const pool = createPool({ connectionString: url, max: 2, applicationName: 'seed-geo' });
try {
  console.log(JSON.stringify({ parsed: rows.length, written: await seedGeoPlaces(pool, rows) }));
} finally {
  await pool.end();
}
