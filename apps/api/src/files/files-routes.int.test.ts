/**
 * T-728 found it: through the real routing (a user transaction around owner checks and non-external
 * handlers) the file routes opened a second user transaction and failed with TenantScopeError.
 * These tests run the routes over the real Drizzle repo and Postgres. Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createDrizzleFilesRepo } from './drizzle-repo';
import { createMemoryObjectStore } from './memory-store';
import { createFilesService } from './service';

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('file routes over the real repo (T-728)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const call = (user: string, method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(payload ? { payload } : {}),
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = createDataAccess({ connectionString: url.href });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    const store = createMemoryObjectStore('test');
    const filesRepo = createDrizzleFilesRepo(data);
    app = await buildApp(
      testDeps({
        db,
        filesRepo,
        files: createFilesService({ repo: filesRepo, store }),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web' as const,
                    csrfToken: 'csrf-1',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('creates an upload, reads its status, completes it, and hides it from another user', async () => {
    const up = await call(A, 'POST', '/v1/files/uploads', {
      purpose: 'resume',
      filename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1000,
    });
    expect(up.statusCode, up.body).toBe(200);
    const { fileId } = up.json<{ fileId: string }>();
    const got = await call(A, 'GET', `/v1/files/${fileId}`);
    expect(got.statusCode, got.body).toBe(200);
    expect((await call(B, 'GET', `/v1/files/${fileId}`)).statusCode).toBe(404);
    const done = await call(A, 'POST', `/v1/files/${fileId}/complete`);
    // No object was uploaded to the memory store, so completing is refused, but not with a 500.
    expect(done.statusCode, done.body).not.toBe(500);
  });
});
