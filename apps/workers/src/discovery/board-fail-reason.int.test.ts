/** T-828 AC 1: a failed crawl through the real tick leaves its reason on the board, and nothing a connector said. */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  ConnectorError,
  ConnectorRegistry,
  createDiscoveryRuntime,
  type SourceConnector,
} from '@autopilot/sources';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runDiscovery } from './tick.js';

const it = originIt(vitestIt);
let failWith: Error = new ConnectorError('http_404', 'x');
const connector: SourceConnector = {
  ats: 'fixture',
  mode: 'api',
  source: {
    key: 'fixture_ats',
    name: 'Fixture ATS',
    licenceNote: 'Synthetic test source.',
    terms: {
      v: 1,
      source: 'fixture_ats',
      access: 'public_api',
      automatedApply: 'allowed',
      attributionRequired: false,
      rawRetentionDays: 90,
      reviewedAt: '2026-12-19',
    },
  },
  list() {
    return Promise.reject(failWith);
  },
  normalize: () => {
    throw new Error('never listed');
  },
};

describe.skipIf(DATABASE_URL === undefined)('T-828 the reason a crawl failed', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('fixture', 'acme')");
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });
  const crawl = async (err: Error) => {
    failWith = err;
    await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      transport: () => Promise.reject(new Error('not used')),
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    });
    await runDiscovery(data, new ConnectorRegistry([connector]), runtime);
    return (
      await tdb.pool.query<{ fail_reason: string | null; row: string }>(
        'SELECT fail_reason, company_boards::text AS row FROM company_boards',
      )
    ).rows[0];
  };

  it('T-828 AC 1: each kind of failure leaves its code, and a secret in the error is nowhere in the row', async () => {
    const secret = 'sk-live-PLANTED-IN-THE-ERROR';
    const cases: [Error, string][] = [
      [new ConnectorError('http_503', secret), 'http_5xx'],
      [new ConnectorError('http_403', secret), 'refused'],
      [new ConnectorError('http_429', secret), 'rate_limited'],
      [new ConnectorError('not_json', secret), 'not_json'],
      [Object.assign(new Error(secret), { code: 'ECONNRESET' }), 'connection'],
      [new Error(secret), 'unexpected'],
    ];
    for (const [err, reason] of cases) {
      const got = await crawl(err);
      expect(got?.fail_reason).toBe(reason);
      expect(got?.row).not.toContain(secret);
    }
  });
});
