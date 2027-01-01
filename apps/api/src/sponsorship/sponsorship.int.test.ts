/**
 * T-855 API against real Postgres: the signal for a company is public history with its source, a match that
 * is not sure shows nothing, and one person's report hides the pair for everybody until it is checked.
 */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { installTestTracer } from '@autopilot/observability/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createProfilesService } from '../profiles/service';
import { createSponsorshipService } from './service';

const A = randomUUID();
const B = randomUUID();
const FILE = 'https://www.dol.gov/agencies/eta/foreign-labor/performance';

describe.skipIf(DATABASE_URL === undefined)('T-855 sponsorship signals (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const seed = (id: string, key: string, name: string, year: number, n: number) =>
    tdb.pool.query(
      `INSERT INTO sponsorship_signals (employer_id, employer_key, name, fiscal_year, certified, kinds, file_name, file_url)
       VALUES ($1, $2, $3, $4, $5, '[{"group":"15","label":"Computer and math","count":2}]', 'LCA_FY.xlsx', $6)`,
      [id, key, name, year, n, FILE],
    );

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    await seed('harbor robotics|CA', 'harbor robotics', 'Harbor Robotics, Inc.', 2024, 5);
    await seed('harbor robotics|CA', 'harbor robotics', 'Harbor Robotics, Inc.', 2023, 3);
    await seed('mercury lane|NY', 'mercury lane', 'Mercury Lane Inc', 2024, 2);
    await seed('mercury lane|TX', 'mercury lane', 'Mercury Lane LLC', 2024, 4);
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        profiles: createProfilesService(),
        sponsorship: createSponsorshipService(),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web',
                    csrfToken: 'csrf-1',
                    sid: 'sid-spon',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  const get = async (user: string, company: string) =>
    (await call(user, 'GET', `/v1/sponsorship?company=${encodeURIComponent(company)}`)).json<{
      signal: {
        employerId: string;
        years: { year: number; certified: number; fileUrl: string }[];
      } | null;
    }>();

  it('T-855 AC 1: shows each year with its count and the link to the file, newest first', async () => {
    const { signal } = await get(A, 'THE Harbor Robotics Inc.');
    expect(signal?.years.map((y) => [y.year, y.certified])).toEqual([
      [2024, 5],
      [2023, 3],
    ]);
    expect(signal?.years[0]?.fileUrl).toBe(FILE);
  });

  it('T-855 AC 3: a name it is not sure of, or two employers share, shows nothing', async () => {
    expect((await get(A, 'Harbor Robotics Labs')).signal).toBeNull();
    expect((await get(A, 'Mercury Lane')).signal).toBeNull();
    expect((await get(A, 'Ab')).signal).toBeNull();
  });

  it('T-855 AC 2: a report hides the pair for everybody, audits without the company, and refuses a made-up id', async () => {
    const bad = await call(A, 'POST', '/v1/sponsorship/report', {
      company: 'Harbor Robotics',
      employerId: 'nope|CA',
    });
    expect(bad.statusCode).toBe(404);
    const ok = await call(A, 'POST', '/v1/sponsorship/report', {
      company: 'Harbor Robotics Inc',
      employerId: 'harbor robotics|CA',
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect((await get(B, 'Harbor Robotics')).signal).toBeNull();
    const audit = await tdb.pool.query(
      "SELECT target_id FROM audit_events WHERE action = 'sponsorship.report'",
    );
    expect(audit.rows).toEqual([{ target_id: A }]);
  });
});
