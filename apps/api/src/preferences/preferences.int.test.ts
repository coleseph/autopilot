/** T-204 preferences API against real Postgres 16. Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createProfilesService } from '../profiles/service';
import { createAiConsentService } from '../ai-consent/service';
import { createPreferencesService } from './service';

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-204 preferences (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let profileA = '';
  let acme = '';
  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
    const c = await tdb.pool.query<{ id: string }>(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme, Inc.', 'acme') RETURNING id",
    );
    acme = c.rows[0]?.id ?? '';
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        profiles: createProfilesService(),
        preferences: createPreferencesService(),
        aiConsent: createAiConsentService(),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web',
                    csrfToken: 'csrf-1',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
    const p = await call(A, 'POST', '/v1/profiles', { name: 'Backend' });
    expect(p.statusCode, p.body).toBe(200);
    profileA = p.json<{ id: string }>().id;
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('returns defaults before anything is saved', async () => {
    const res = await call(A, 'GET', `/v1/profiles/${profileA}/preferences`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      compFloor: null,
      compCurrency: 'USD',
      compBasis: 'base',
      locations: [],
      excludedCompanies: [],
    });
  });

  it('validates and round-trips a full preference set (AC 1)', async () => {
    const body = {
      compFloor: 150000,
      compTarget: 180000,
      compCurrency: 'USD',
      compBasis: 'total',
      locations: [
        { text: 'Austin, TX', radiusMiles: 40 },
        { text: 'Remote' },
        { text: 'Colorado' },
      ],
      workModes: ['remote', 'hybrid', 'remote'],
      relocationOk: false,
      companySizes: ['51-200', '201-1000'],
      industries: ['fintech', 'devtools'],
      visaSponsorshipNeeded: false,
      startDate: '2027-02-01',
    };
    const put = await call(A, 'PUT', `/v1/profiles/${profileA}/preferences`, body);
    expect(put.statusCode, put.body).toBe(200);
    const got = (await call(A, 'GET', `/v1/profiles/${profileA}/preferences`)).json<
      Record<string, unknown>
    >();
    expect(got).toMatchObject({
      compFloor: 150000,
      compTarget: 180000,
      compBasis: 'total',
      workModes: ['remote', 'hybrid'],
      relocationOk: false,
      companySizes: ['51-200', '201-1000'],
      industries: ['fintech', 'devtools'],
      visaSponsorshipNeeded: false,
      startDate: '2027-02-01',
    });
    const locs = got['locations'] as {
      text: string;
      kind: string;
      radiusMiles: number;
      city: string | null;
      resolved: boolean;
    }[];
    expect(locs.map((l) => [l.text, l.kind, l.radiusMiles])).toEqual([
      ['Austin, TX', 'city', 40],
      ['Remote', 'remote', 25],
      ['Colorado', 'state', 25],
    ]);
  });

  it('rejects a floor above the target, unknown places and bad shapes', async () => {
    const url = `/v1/profiles/${profileA}/preferences`;
    expect((await call(A, 'PUT', url, { compFloor: 200, compTarget: 100 })).statusCode).toBe(400);
    expect((await call(A, 'PUT', url, { locations: [{ text: 'Paris, France' }] })).statusCode).toBe(
      400,
    );
    expect((await call(A, 'PUT', url, { compBasis: 'weekly' })).statusCode).toBe(400);
    expect((await call(A, 'PUT', url, { unknown: 1 })).statusCode).toBe(400);
  });

  it('T-854 AC 4: where you are now and the graduation month are stored, kept by a save that omits them, cleared by null, and refused when malformed', async () => {
    const url = `/v1/profiles/${profileA}/preferences`;
    const get = async () => (await call(A, 'GET', url)).json<Record<string, unknown>>();
    expect(await get()).toMatchObject({ careerStage: null, graduation: null });
    const saved = await call(A, 'PUT', url, { careerStage: 'student', graduation: '2027-05' });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(await get()).toMatchObject({ careerStage: 'student', graduation: '2027-05' });
    // An older client that does not send them leaves them alone.
    expect((await call(A, 'PUT', url, { compFloor: 100 })).statusCode).toBe(200);
    expect(await get()).toMatchObject({ careerStage: 'student', graduation: '2027-05' });
    expect((await call(A, 'PUT', url, { careerStage: null, graduation: null })).statusCode).toBe(
      200,
    );
    expect(await get()).toMatchObject({ careerStage: null, graduation: null });
    for (const bad of [
      { careerStage: 'pupil' },
      { graduation: '2027-13' },
      { graduation: '05/2027' },
    ])
      expect((await call(A, 'PUT', url, bad)).statusCode).toBe(400);
  });

  it('excluded companies match by normalized name and id (AC 2)', async () => {
    const url = `/v1/profiles/${profileA}/preferences`;
    const res = await call(A, 'PUT', url, { excludedCompanyNames: ['ACME corp', 'Nowhere Ltd'] });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      excludedCompanies: [{ id: acme, name: 'Acme, Inc.' }],
      unresolvedCompanyNames: ['Nowhere Ltd'],
    });
    const byId = await call(A, 'PUT', url, { excludedCompanyIds: [acme, acme] });
    expect(byId.json<{ excludedCompanies: unknown[] }>().excludedCompanies).toHaveLength(1);
    const missing = await call(A, 'PUT', url, { excludedCompanyIds: [randomUUID()] });
    expect(missing.statusCode).toBe(400);
  });

  it('T-894 AC 2: an excluded name keeps every company with that name, so a typed page of it stays hidden too', async () => {
    const url = `/v1/profiles/${profileA}/preferences`;
    const typed = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
      )
    ).rows[0]?.id as string;
    const res = await call(A, 'PUT', url, { excludedCompanyNames: ['Acme'] });
    expect(res.statusCode, res.body).toBe(200);
    const ids = res
      .json<{ excludedCompanies: { id: string }[] }>()
      .excludedCompanies.map((c) => c.id);
    expect(ids.sort()).toEqual([acme, typed].sort());
  });

  it("another user cannot read or write a profile's preferences", async () => {
    const url = `/v1/profiles/${profileA}/preferences`;
    expect((await call(B, 'GET', url)).statusCode).toBe(404);
    expect((await call(B, 'PUT', url, { compFloor: 1 })).statusCode).toBe(404);
  });
});
