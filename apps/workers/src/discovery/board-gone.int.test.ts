/** T-829 AC 2: a crawl that finds the board gone (404, 410) counts towards retiring it; no other failure does. */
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
let failWith = 'http_404';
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
    return Promise.reject(new ConnectorError(failWith, 'the board answered with a status'));
  },
  normalize: () => {
    throw new Error('never listed');
  },
};

describe.skipIf(DATABASE_URL === undefined)('T-829 a crawl that finds a board gone', () => {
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
  const crawl = async (code: string) => {
    failWith = code;
    await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      transport: () => Promise.reject(new Error('not used')),
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
    });
    await runDiscovery(data, new ConnectorRegistry([connector]), runtime);
    return (
      await tdb.pool.query<{ gone_count: number; health: string }>(
        'SELECT gone_count, health FROM company_boards',
      )
    ).rows[0];
  };

  it('T-829 AC 2: a 404 or 410 from the crawl counts as gone, a 403 or 503 only as a failure, and a failure does not clear the count', async () => {
    expect(await crawl('http_404')).toEqual({ gone_count: 1, health: 'gone' });
    expect(await crawl('http_503')).toEqual({ gone_count: 1, health: 'failing' });
    expect(await crawl('http_403')).toEqual({ gone_count: 1, health: 'failing' });
    expect(await crawl('http_410')).toEqual({ gone_count: 2, health: 'gone' });
    expect(await crawl('unknown_company')).toEqual({ gone_count: 3, health: 'gone' });
  });
});
