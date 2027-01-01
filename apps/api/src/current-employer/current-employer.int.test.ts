/**
 * T-998 API against real Postgres: the first answer and tightening need no step-up; allowing or
 * replacing an excluded employer does (AC 5); the audit rows carry counts and never a name (AC 6).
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
import { createCurrentEmployerService } from './service';

const A = randomUUID();
const now = (): number => Math.floor(Date.now() / 1000);

describe.skipIf(DATABASE_URL === undefined)('T-998 current employer API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (method: string, mode: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url: '/v1/current-employer',
      headers: { 'x-test-user': A, 'x-test-mode': mode, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const employers = (list: [string, string][]) => ({
    none: false,
    client: 'web',
    employers: list.map(([name, answer]) => ({ name, answer })),
  });
  const audit = async () =>
    (
      await tdb.pool.query<{ action: string; target_id: string; reason: string }>(
        "SELECT action, target_id, reason FROM audit_events WHERE action LIKE 'employer_answers.%' ORDER BY created_at, id",
      )
    ).rows;

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      A,
      'w_a',
      'a@x.test',
    ]);
    await tdb.pool.query("INSERT INTO profiles (user_id, name) VALUES ($1, 'Nurse')", [A]);
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        profiles: createProfilesService(),
        currentEmployer: createCurrentEmployerService(),
        principals: {
          resolve: (h) =>
            Promise.resolve({
              userId: h['x-test-user'] as string,
              audience: 'web' as const,
              csrfToken: 'csrf-1',
              sid: 'sid-employer',
              authTime: now(),
              ...(h['x-test-mode'] === 'no-step-up'
                ? {}
                : { stepUp: { method: 'passkey' as const, at: now() } }),
            }),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('starts unanswered, then saves the first answer without step-up', async () => {
    expect((await call('GET', 'no-step-up')).json()).toEqual({
      answered: false,
      none: false,
      employers: [],
    });
    const res = await call(
      'PATCH',
      'no-step-up',
      employers([
        ['Acme Corp', 'never'],
        ['Globex', 'usual'],
      ]),
    );
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      answered: true,
      none: false,
      employers: [
        { name: 'Acme Corp', answer: 'never' },
        { name: 'Globex', answer: 'usual' },
      ],
    });
  });

  it('T-998 AC 5: refuses to allow or drop an excluded employer without step-up', async () => {
    const relax = await call('PATCH', 'no-step-up', employers([['Acme Corp', 'usual']]));
    expect(relax.statusCode, relax.body).toBe(409);
    expect(JSON.stringify(relax.json())).toContain('needs_step_up_route');
    const drop = await call('PATCH', 'no-step-up', { none: true, employers: [], client: 'web' });
    expect(drop.statusCode).toBe(409);
    const put = await call('PUT', 'no-step-up', employers([['Acme Corp', 'usual']]));
    expect(put.statusCode).toBe(403);
    expect(put.json<{ error: { code: string } }>().error.code).toBe('step_up_required');
    expect(
      (await call('GET', 'no-step-up')).json<{ employers: unknown[] }>().employers,
    ).toHaveLength(2);
  });

  it('lets a tightening or the same exclusion through, and a step-up change replace it (AC 5)', async () => {
    const keep = await call(
      'PATCH',
      'no-step-up',
      employers([
        ['ACME corp.', 'never'],
        ['Initech', 'never'],
      ]),
    );
    expect(keep.statusCode, keep.body).toBe(200);
    const lift = await call('PUT', 'stepped', employers([['Initech', 'never']]));
    expect(lift.statusCode, lift.body).toBe(200);
    expect(lift.json<{ employers: unknown[] }>().employers).toHaveLength(1);
  });

  it('refuses a duplicate employer and an empty answer', async () => {
    const dup = await call(
      'PATCH',
      'no-step-up',
      employers([
        ['Initech', 'never'],
        ['initech inc', 'never'],
      ]),
    );
    expect(dup.statusCode, dup.body).toBe(400);
    expect((await call('PATCH', 'no-step-up', employers([]))).statusCode).toBe(400);
  });

  it('T-998 AC 6: records no employer now, and audit rows carry counts and never a name', async () => {
    const res = await call('PUT', 'stepped', { none: true, employers: [], client: 'ios' });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ answered: true, none: true, employers: [] });
    const rows = await audit();
    expect(rows.map((r) => r.action)).toEqual([
      'employer_answers.set',
      'employer_answers.set',
      'employer_answers.loosen',
      'employer_answers.loosen',
    ]);
    expect(rows.map((r) => r.reason)).toEqual([
      'client_web',
      'client_web',
      'client_web',
      'client_ios',
    ]);
    const all = JSON.stringify(rows).toLowerCase();
    for (const name of ['acme', 'globex', 'initech']) expect(all).not.toContain(name);
    expect(rows[0]?.target_id).toBe('never:1,usual:1,left:0');
  });

  it('T-998: matches a company record with the same folded name and shows it back', async () => {
    await tdb.pool.query(
      "INSERT INTO companies (name, normalized_name) VALUES ('Initech', 'initech')",
    );
    const res = await call('PUT', 'stepped', employers([['Initech, Inc.', 'never']]));
    expect(res.statusCode, res.body).toBe(200);
    expect(
      res.json<{ employers: { matchedCompany: string | null }[] }>().employers[0],
    ).toMatchObject({
      matchedCompany: 'Initech',
    });
    const stored = await tdb.pool.query<{ company_id: string | null }>(
      "SELECT company_id FROM employer_answers WHERE user_id = $1 AND answer = 'never'",
      [A],
    );
    expect(stored.rows[0]?.company_id).not.toBeNull();
  });
});
