/**
 * T-836 part 1c: the affiliation routes over a real database as the deployed employer login. A
 * student organisation asks a verified school, the school's owner confirms, either side ends it, and
 * an employer organisation reaches none of it.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { employerRoutes } from '@autopilot/contracts/employer';
import { employerSignIn, withEmployerTx } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from '@autopilot/db/testing';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeProvider } from '../auth/fake-provider';
import { buildEmployerApp } from './app';
import { deriveEmployerSecrets } from './session';
import type { EmployerDeps } from './types';

const CSRF = 'csrf-affiliations';
const club = randomUUID();
const dean = randomUUID();
const boss = randomUUID();
const clubOrg = randomUUID();
const schoolOrg = randomUUID();
const firmOrg = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-836 affiliation routes', () => {
  let tdb: TestDatabase;
  let app: FastifyInstance;

  const call = async (
    user: string,
    method: 'GET' | 'POST',
    url: string,
    payload?: Record<string, unknown>,
  ) => {
    const res = await app.inject({
      method,
      url,
      headers: { 'x-test-employer': user, 'x-csrf-token': CSRF },
      ...(payload === undefined ? {} : { payload }),
    });
    return { status: res.statusCode, body: res.json<{ id?: string; items?: unknown[] }>() };
  };
  const status = async (id: string) =>
    (
      await tdb.pool.query<{ s: string }>(
        'SELECT verification_status AS s FROM employer_orgs WHERE id = $1',
        [id],
      )
    ).rows[0]?.s;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    for (const [id, sub] of [
      [club, 'club'],
      [dean, 'dean'],
      [boss, 'boss'],
    ] as const)
      await tdb.pool.query(
        `INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)`,
        [id, sub, `${sub}@aff.test`],
      );
    for (const [id, name, kind, by, st] of [
      [clubOrg, 'Club', 'student_org', club, 'unverified'],
      [schoolOrg, 'School', 'school', dean, 'verified'],
      [firmOrg, 'Firm', 'employer', boss, 'verified'],
    ] as const) {
      await tdb.pool.query(
        `INSERT INTO employer_orgs (id, name, created_by, kind, verification_status) VALUES ($1, $2, $3, $4, $5)`,
        [id, name, by, kind, st],
      );
      await tdb.pool.query(
        `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner')`,
        [id, by],
      );
    }
    const db = await loginDatabase(tdb, 'employer');
    const deps: EmployerDeps = {
      principals: {
        resolve: (headers) =>
          Promise.resolve(
            typeof headers['x-test-employer'] === 'string'
              ? {
                  employerUserId: headers['x-test-employer'],
                  audience: 'employer' as const,
                  csrfToken: CSRF,
                  sessionRef: 's',
                }
              : null,
          ),
      },
      auth: {
        provider: new FakeProvider(),
        secrets: deriveEmployerSecrets('employer-auth-'.padEnd(32, 'x')),
        redirectUri: 'https://employers.autopilot.test/auth/callback',
        signIn: (input) => employerSignIn(db, input),
        now: () => Date.now(),
      },
      data: {
        withEmployerTx: (scope, fn) => withEmployerTx(db, scope, fn),
        ping: () => Promise.resolve(),
      },
      logger: { warn: () => undefined, error: () => undefined },
      webOrigin: 'http://localhost:3100',
      trustProxyHops: 0,
      hsts: false,
      clientAssertionKeys: [],
      randomBytes: (n) => randomBytes(n),
      kv: new MemoryKv(),
      now: () => Date.now(),
    };
    app = await buildEmployerApp(deps, { routes: employerRoutes });
  });
  afterAll(async () => {
    await app.close();
    await tdb.drop();
  });

  it('T-836: ask, confirm, verify and end, each by the right kind of organisation and nobody else', async () => {
    const mine = `/v1/employer/orgs/${clubOrg}/affiliations`;
    // An employer organisation reaches none of it.
    expect((await call(boss, 'GET', `/v1/employer/orgs/${firmOrg}/affiliations`)).status).toBe(403);
    expect(
      (
        await call(boss, 'POST', `/v1/employer/orgs/${firmOrg}/affiliations`, {
          schoolOrgId: schoolOrg,
        })
      ).status,
    ).toBe(403);
    // Exactly one school: both or neither is a bad request.
    expect(
      (await call(club, 'POST', mine, { schoolOrgId: schoolOrg, schoolName: 'State U' })).status,
    ).toBe(400);
    expect((await call(club, 'POST', mine, {})).status).toBe(400);
    const asked = await call(club, 'POST', mine, { schoolOrgId: schoolOrg });
    expect(asked.status).toBe(200);
    const id = asked.body.id ?? '';
    expect((await call(club, 'POST', mine, { schoolName: 'State U' })).status).toBe(409);
    expect((await call(club, 'GET', mine)).body.items).toHaveLength(1);
    expect(await status(clubOrg)).toBe('pending');
    // The student organisation cannot vouch for itself.
    expect((await call(club, 'POST', `${mine}/${id}/confirm`, {})).status).toBe(403);
    // The school's owner confirms, through the school's own path.
    const theirs = `/v1/employer/orgs/${schoolOrg}/affiliations/${id}`;
    expect((await call(dean, 'POST', `${theirs}/confirm`, {})).status).toBe(200);
    expect(await status(clubOrg)).toBe('verified');
    // Either side may end it, and a second end finds nothing open.
    expect(
      (await call(club, 'POST', `${mine}/${id}/end`, { reason: 'student_org_ended' })).status,
    ).toBe(200);
    expect(await status(clubOrg)).toBe('lapsed');
    expect(
      (await call(club, 'POST', `${mine}/${id}/end`, { reason: 'student_org_ended' })).status,
    ).toBe(404);
  });
});
