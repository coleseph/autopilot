/** T-203 resume import API against real Postgres 16 (RLS, outbox in the same transaction). Skipped when DATABASE_URL is unset. */
import { randomUUID } from 'node:crypto';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createExperienceService, importOutboxKey } from './service';

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-203 resume import API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (user: string, method: 'GET' | 'POST', url: string, body?: object) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const file = async (user: string, purpose = 'resume', scan = 'clean') =>
    (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO files (user_id, purpose, object_key, sha256, scan_status) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [user, purpose, `k/${randomUUID()}`, 'x', scan],
      )
    ).rows[0]?.id ?? '';
  const count = async (q: string, args: unknown[]) =>
    (await tdb.pool.query<{ n: number }>(q, args)).rows[0]?.n;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = createDataAccess({ connectionString: url.href });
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
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        experience: createExperienceService(),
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
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('creates one import and one outbox row per file, however often it is posted', async () => {
    const fileId = await file(A);
    const first = await call(A, 'POST', '/v1/experience/imports', { fileId });
    expect(first.statusCode, first.body).toBe(200);
    const created = first.json<{ id: string; status: string; fileId: string }>();
    expect(created).toMatchObject({ fileId, status: 'queued' });

    const again = await call(A, 'POST', '/v1/experience/imports', { fileId });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json<{ id: string }>().id).toBe(created.id);

    expect(
      await count('SELECT count(*)::int AS n FROM resume_imports WHERE file_id = $1', [fileId]),
    ).toBe(1);
    const outbox = await tdb.pool.query<{ topic: string; payload: unknown; user_id: string }>(
      'SELECT topic, payload, user_id FROM outbox WHERE idempotency_key = $1',
      [importOutboxKey(created.id)],
    );
    expect(outbox.rows).toEqual([
      { topic: 'workflow.resume_import', payload: { importId: created.id, userId: A }, user_id: A },
    ]);

    const got = await call(A, 'GET', `/v1/experience/imports/${created.id}`);
    expect(got.statusCode, got.body).toBe(200);
    expect(got.json()).toEqual(created);
  });

  it("refuses another user's file, an unknown id and a non-resume file with the same 404, writing nothing", async () => {
    const fileA = await file(A);
    for (const [user, fileId] of [
      [B, fileA],
      [A, randomUUID()],
      [A, await file(A, 'writing_sample')],
    ] as const) {
      const res = await call(user, 'POST', '/v1/experience/imports', { fileId });
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('not_found');
      expect(
        await count('SELECT count(*)::int AS n FROM resume_imports WHERE file_id = $1', [fileId]),
      ).toBe(0);
    }
    expect(await count('SELECT count(*)::int AS n FROM outbox WHERE user_id = $1', [B])).toBe(0);
  });

  it('returns 409 file_not_ready until the scan is clean', async () => {
    const fileId = await file(A, 'resume', 'pending');
    const res = await call(A, 'POST', '/v1/experience/imports', { fileId });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<{ error: { details?: unknown } }>().error.details).toEqual([
      { path: 'fileId', code: 'file_not_ready' },
    ]);
    expect(
      await count('SELECT count(*)::int AS n FROM resume_imports WHERE file_id = $1', [fileId]),
    ).toBe(0);
  });

  it("hides one user's import from another", async () => {
    const fileId = await file(A);
    const id = (await call(A, 'POST', '/v1/experience/imports', { fileId })).json<{ id: string }>()
      .id;
    const res = await call(B, 'GET', `/v1/experience/imports/${id}`);
    expect(res.statusCode, res.body).toBe(404);
  });
});
