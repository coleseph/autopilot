/**
 * T-834 on real Postgres: the staged first load. A stand-in for the crawl workers looks at released
 * boards (and fails those of one hiring system when a test says so); the bootstrap reads the boards'
 * own ledger columns, so it resumes from the database after a kill and stops on its limits.
 */
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runBootstrap, stopReason, type BootstrapOptions } from './bootstrap-jobs.js';
import type { RolloutState } from '@autopilot/db';

const it = originIt(vitestIt);

const CSV = [
  'company,ats,slug',
  ...['greenhouse', 'lever', 'ashby'].flatMap((ats) =>
    Array.from({ length: 10 }, (_, i) => `Co ${ats} ${String(i)},${ats},${ats}-co-${String(i)}`),
  ),
].join('\n');

describe.skipIf(DATABASE_URL === undefined)('T-834 bootstrap-jobs', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const opts: BootstrapOptions = { env: 'dev', stages: [12, 'all'], pollMs: 1, waitMs: 60_000 };

  const count = async (where = 'true'): Promise<number> =>
    Number(
      (
        await tdb.pool.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM company_boards WHERE ${where}`,
        )
      ).rows[0]?.n,
    );

  /** The crawl workers: look at every released board; boards of the `failAts` systems fail. */
  const crawl =
    (failAts: readonly string[] = []) =>
    async (): Promise<void> => {
      await tdb.pool.query(
        `UPDATE company_boards SET last_checked_at = now(), due_at = NULL,
         failing_since = CASE WHEN ats = ANY($1::text[]) THEN now() END,
         fail_reason = CASE WHEN ats = ANY($1::text[]) THEN 'not_json' END
       WHERE due_at IS NOT NULL AND due_at <> 'infinity' AND last_checked_at IS NULL`,
        [failAts],
      );
    };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 3 });
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('T-834 AC 1: goes from an empty database to every board released in one command, and never seeds twice', async () => {
    const out = await runBootstrap({ data, directoryText: CSV, sleep: crawl() }, opts);
    expect(out.status).toBe('done');
    expect(await count()).toBe(30);
    expect(await count("due_at = 'infinity'")).toBe(0);
    expect(await count('last_checked_at IS NOT NULL')).toBe(30);
    // The same command again changes nothing.
    const again = await runBootstrap({ data, directoryText: CSV, sleep: crawl() }, opts);
    expect(again.status).toBe('done');
    expect(await count()).toBe(30);
  });

  it('T-834 AC 1: a kill after each stage is resumed from the ledger, with the same result', async () => {
    await tdb.pool.query('DELETE FROM company_boards');
    let calls = 0;
    const killAt = (k: number) => async () => {
      calls += 1;
      if (calls === k) throw new Error('killed');
      await crawl()();
    };
    for (const k of [1, 2]) {
      calls = 0;
      await expect(
        runBootstrap({ data, directoryText: CSV, sleep: killAt(k) }, opts),
      ).rejects.toThrow('killed');
    }
    const done = await runBootstrap({ data, sleep: crawl() }, opts);
    expect(done.status).toBe('done');
    expect(await count()).toBe(30);
    expect(await count('last_checked_at IS NOT NULL')).toBe(30);
  });

  it('T-834 AC 2: bad connectors stop the rollout at the first stage (two of three systems fail, so 12 boards always hold two failing) and the rest stays held', async () => {
    await tdb.pool.query('DELETE FROM company_boards');
    const out = await runBootstrap(
      { data, directoryText: CSV, sleep: crawl(['lever', 'ashby']) },
      opts,
    );
    expect(out.status).toBe('stopped');
    if (out.status !== 'stopped') return;
    expect(out.stage).toBe(12);
    expect(out.reason).toMatch(/fail/);
    expect(out.state.released).toBe(12);
    expect(await count("due_at = 'infinity'")).toBe(18);
  });

  it('waits, then says so, when a stage has not settled within the time given', async () => {
    await tdb.pool.query('DELETE FROM company_boards');
    let t = Date.now();
    const out = await runBootstrap(
      {
        data,
        directoryText: CSV,
        now: () => new Date(t),
        sleep: () => {
          t += 60_000;
          return Promise.resolve();
        },
      },
      { ...opts, waitMs: 120_000 },
    );
    expect(out.status).toBe('waiting');
  });

  it('refuses production without the explicit flag', async () => {
    await expect(runBootstrap({ data, sleep: crawl() }, { env: 'prod' })).rejects.toThrow(
      /production/,
    );
  });
});

describe('runbook', () => {
  it('T-834 AC 3: the runbook lists each step cole has to do himself', async () => {
    const { readFileSync } = await import('node:fs');
    const text = readFileSync(
      new URL('../../../../docs/runbooks/job-database.md', import.meta.url),
      'utf8',
    );
    const section = text.split('## Steps only cole does himself')[1] ?? '';
    expect(section.match(/^- /gm)?.length).toBeGreaterThanOrEqual(4);
    expect(section).toContain('--i-mean-production');
  });
});

describe('stopReason', () => {
  const ok: RolloutState = {
    held: 0,
    released: 100,
    checked: 100,
    failing: 5,
    paused: 0,
    hostHolds: 0,
    jobs: 1000,
    reasons: {},
    bySystem: [{ ats: 'lever', checked: 20, failing: 2 }],
  };
  it('goes on when the numbers are in bounds', () => {
    expect(stopReason(ok, { env: 'dev' })).toBeNull();
  });
  it('stops on a share of failing boards, a failing connector, a paused board or a held host', () => {
    expect(stopReason({ ...ok, failing: 30 }, { env: 'dev' })).toMatch(/fail/);
    expect(
      stopReason({ ...ok, bySystem: [{ ats: 'ashby', checked: 6, failing: 4 }] }, { env: 'dev' }),
    ).toMatch(/ashby connector/);
    expect(stopReason({ ...ok, paused: 1 }, { env: 'dev' })).toMatch(/paused/);
    expect(stopReason({ ...ok, hostHolds: 1 }, { env: 'dev' })).toMatch(/budget/);
  });
});
