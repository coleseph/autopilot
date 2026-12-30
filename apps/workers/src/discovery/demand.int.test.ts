/**
 * T-823 AC 4 on real Postgres: a board somebody is waiting on is checked at the demand cadence (at
 * most 6 hours between checks), and every other board at the base cadence (up to 24 hours).
 * Demand is an open job with a title an active profile targets, or a live application on one of the
 * board's jobs. The crawl worker learns yes or no per board and nothing about who.
 */
import { Readable } from 'node:stream';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import {
  ConnectorRegistry,
  createDiscoveryRuntime,
  DEMAND_MAX_INTERVAL_S,
  type SourceConnector,
  type Transport,
} from '@autopilot/sources';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runDiscovery } from './tick.js';

const it = originIt(vitestIt);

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
  async list(board, client, signal) {
    await client.fetch({ url: `https://board.fixture-ats.test/api/${board.slug}/jobs` }, signal);
    return {
      notModified: false,
      postings: [
        {
          externalId: `${board.slug}-1`,
          url: `https://board.fixture-ats.test/${board.slug}/jobs/1`,
          payload: {},
        },
      ],
    };
  },
  normalize(p, board) {
    return { externalId: p.externalId, canonicalUrl: p.url, title: `Engineer at ${board.slug}` };
  },
};

/** Five and a half hours: one unchanged listing more takes it over the demand cap, under the base one. */
const START_INTERVAL_S = 20_000;

describe.skipIf(DATABASE_URL === undefined)('T-823 AC 4: demand decides the cadence', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const transport: Transport = () =>
    Promise.resolve({ status: 200, headers: {}, body: Readable.from([Buffer.from('[]')]) });
  const one = async (text: string, args: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const refresh = async () => {
    await tdb.pool.query('UPDATE company_boards SET last_checked_at = NULL, due_at = NULL');
    const runtime = createDiscoveryRuntime({
      userAgent: 'AutopilotBot/0.1 (+https://autopilot.example/bot)',
      transport,
      resolve: () => Promise.resolve([{ address: '93.184.216.34', family: 4 }]),
      hostPolicy: { maxConcurrent: 4, minIntervalMs: 0 },
    });
    return runDiscovery(data, new ConnectorRegistry([connector]), runtime);
  };
  const intervals = async (): Promise<Record<string, number>> => {
    const r = await tdb.pool.query<{ slug: string; s: number }>(
      'SELECT slug, refresh_interval_s AS s FROM company_boards ORDER BY slug',
    );
    return Object.fromEntries(r.rows.map((x) => [x.slug, x.s]));
  };
  const user = async (n: number, status = 'active'): Promise<string> =>
    one(
      `INSERT INTO users (id, workos_user_id, email, status)
       VALUES (gen_random_uuid(), $1, $2, $3) RETURNING id`,
      [`wos_t823_${String(n)}`, `t823-${String(n)}@example.test`, status],
    );
  const target = async (userId: string, titleId: string): Promise<void> => {
    const profile = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1, 'P', true) RETURNING id",
      [userId],
    );
    await tdb.pool.query(
      'INSERT INTO profile_titles (user_id, profile_id, title_id) VALUES ($1, $2, $3)',
      [userId, profile, titleId],
    );
  };
  const jobOf = (slug: string): Promise<string> =>
    one('SELECT id FROM jobs WHERE external_id = $1', [`${slug}-1`]);

  /** Five boards with one job each, and who is waiting on which. */
  const seed = async (): Promise<void> => {
    for (const slug of ['applied', 'archived', 'matched', 'plain', 'wanted'])
      await tdb.pool.query("INSERT INTO company_boards (ats, slug) VALUES ('fixture', $1)", [slug]);
    expect(await refresh()).toMatchObject({ ok: 5, jobs: 5 });

    const family = await one(
      "INSERT INTO title_families (name, track) VALUES ('T-823', 'tech') RETURNING id",
    );
    const title = (name: string): Promise<string> =>
      one(
        'INSERT INTO title_catalog (title, normalized, family_id) VALUES ($1, lower($1), $2) RETURNING id',
        [name, family],
      );
    const wanted = await title('T-823 Platform Engineer');
    const shelved = await title('T-823 Data Engineer');
    await tdb.pool.query('UPDATE jobs SET title_id = $2 WHERE id = $1', [
      await jobOf('wanted'),
      wanted,
    ]);
    await tdb.pool.query('UPDATE jobs SET title_id = $2 WHERE id = $1', [
      await jobOf('archived'),
      shelved,
    ]);
    // An active profile targets the first title; the second is targeted only by a disabled user.
    await target(await user(1), wanted);
    await target(await user(2, 'disabled'), shelved);
    // An application under way on one board's job; on another's only a match nobody acted on.
    const applicant = await user(3);
    for (const [slug, state] of [
      ['applied', 'queued'],
      ['matched', 'matched'],
    ] as const) {
      await tdb.pool.query(
        "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1, $2, $3, 'manual', 'fixture')",
        [applicant, await jobOf(slug), state],
      );
    }
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-823 AC 4: checks a board with demand every 6 hours at most, and the others at the base cadence', async () => {
    await seed();
    await tdb.pool.query('UPDATE company_boards SET refresh_interval_s = $1', [START_INTERVAL_S]);
    // The same listing again: every board's interval grows by half, up to its cap.
    expect(await refresh()).toMatchObject({ failed: 0 });
    expect(await intervals()).toEqual({
      applied: DEMAND_MAX_INTERVAL_S,
      archived: 30_000,
      matched: 30_000,
      plain: 30_000,
      wanted: DEMAND_MAX_INTERVAL_S,
    });
  });
});
