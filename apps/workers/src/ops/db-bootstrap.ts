/**
 * One-time database bootstrap on RDS (T-702 part 2): `pnpm ops:db-bootstrap`, run by an operator with
 * DATABASE_URL set to the RDS master. The statements live in packages/db (raw SQL stays there); this
 * only reads the CA bundle and calls it. Safe to run again. See docs/runbooks/db-iam.md.
 */
import { readFileSync } from 'node:fs';
import { bootstrapDatabase } from '@autopilot/db';

const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') {
  process.stderr.write('db-bootstrap: DATABASE_URL (the RDS master) is required\n');
  process.exit(78);
}
// Node's default trust store lacks the RDS CA: verify against the bundle in the repo.
const ca = readFileSync(
  process.env['DB_SSL_CA_FILE'] ??
    new URL('../../../../deploy/certs/rds-global-bundle.pem', import.meta.url),
  'utf8',
);
await bootstrapDatabase(url, ca);
process.stdout.write('db-bootstrap: ok\n');
