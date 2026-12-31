/** T-304: workers adapter against real Postgres: seed, probe, retire (HAR-style fake transport). */
import type { createDataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { createDiscoveryRuntime, seedFromDirectory } from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { Readable } from 'node:stream';
import { dbRegistryStore, runDirectorySeed, runHealthPass } from './index.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
let virtualNow = 0;
const virtualClock = {
  now: () => virtualNow,
  sleep: (ms: number) => {
    virtualNow += ms;
    return Promise.resolve();
  },
};
const UA = 'AutopilotBot/0.1 (+https://autopilot.example/bot)';

describe.skipIf(DATABASE_URL === undefined)('T-304 registry jobs', () => {
  let tdb: TestDatabase;
  let data: ReturnType<typeof createDataAccess>;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('seeds from a directory file, probes every board once, and retires a board that stays gone', async () => {
    const directory = JSON.stringify([
      { company: 'Live Co', ats: 'greenhouse', slug: 'live-co' },
      { company: 'Dead Co', ats: 'lever', slug: 'dead-co' },
      { company: 'Flaky Co', ats: 'ashby', slug: 'FlakyCo' },
      { company: 'Live Lever', ats: 'lever', slug: 'live-lever-co' },
    ]);
    const store = dbRegistryStore(data);
    expect(await seedFromDirectory(store, directory)).toMatchObject({ created: 4, existing: 0 });
    expect(await seedFromDirectory(store, directory)).toMatchObject({ created: 0, existing: 4 });

    const rt = createDiscoveryRuntime({
      userAgent: UA,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
      // A 503 pauses its host for 30 s; the test must not wait for real.
      clock: virtualClock,
      transport: (req) => {
        const url = req.url.href;
        const status = url.includes('live-') ? 200 : url.includes('dead-co') ? 404 : 503;
        return Promise.resolve({ status, headers: {}, body: Readable.from([Buffer.from('{}')]) });
      },
    });
    const first = await runHealthPass(data, rt.fetcher);
    expect(first).toMatchObject({ probed: 4, ok: 2, gone: 1, errors: 1 });
    const rows = await tdb.pool.query(
      'SELECT slug, health FROM company_boards ORDER BY slug COLLATE "C"',
    );
    expect(rows.rows).toEqual([
      { slug: 'FlakyCo', health: 'degraded' },
      { slug: 'dead-co', health: 'gone' },
      { slug: 'live-co', health: 'ok' },
      { slug: 'live-lever-co', health: 'ok' },
    ]);
    // Force the dead board to be due again and probe until retirement.
    for (let i = 0; i < 2; i++) {
      await tdb.pool.query(
        "UPDATE company_boards SET last_checked_at = now() - interval '30 days', gone_first_at = gone_first_at - interval '4 days'",
      );
      await runHealthPass(data, rt.fetcher);
    }
    const dead = await tdb.pool.query(
      "SELECT retired_at FROM company_boards WHERE slug = 'dead-co'",
    );
    expect((dead.rows[0] as { retired_at: Date | null }).retired_at).not.toBeNull();
    const live = await tdb.pool.query(
      "SELECT retired_at FROM company_boards WHERE slug = 'live-co'",
    );
    expect((live.rows[0] as { retired_at: Date | null }).retired_at).toBeNull();
  });

  it('T-951 AC 2: the operator import run twice adds nothing the second time and keeps the credit', async () => {
    const directory = JSON.stringify([
      { company: 'Import Co', ats: 'greenhouse', slug: 'import-co' },
      { company: 'Import Two', ats: 'lever', slug: 'import-two' },
    ]);
    const first = await runDirectorySeed(data, directory);
    const second = await runDirectorySeed(data, directory);
    expect(first).toMatchObject({ created: 2, existing: 0 });
    expect(second).toMatchObject({ created: 0, existing: 2 });
    expect(second.attribution).toContain('CC BY 4.0');
    const rows = await tdb.pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM company_boards WHERE slug IN ('import-co', 'import-two') AND discovered_via = 'directory'",
    );
    expect(rows.rows[0]?.n).toBe('2');
  });
});
