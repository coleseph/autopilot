/**
 * T-951, real Postgres: a careers page request is the user's own under RLS; the app can insert and
 * read but never change an outcome; a worker in scope `discovery` claims across users and writes the
 * outcome columns once; account deletion removes the user's requests.
 */
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataAccessHandle } from './access.js';
import {
  countPendingCompanyPages,
  decideCompanyPage,
  insertCompanyPage,
  listCompanyPages,
  claimCompanyPages,
} from './company-pages.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from './__tests__/db.js';

describe.skipIf(DATABASE_URL === undefined)('T-951 company page requests', () => {
  let tdb: TestDatabase;
  let app: DataAccessHandle;
  let worker: DataAccessHandle;
  const a = randomUUID();
  const b = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    app = await loginDataAccess(tdb, 'app');
    worker = await loginDataAccess(tdb, 'worker');
    for (const [i, id] of [a, b].entries()) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos-${String(i)}-${id}`,
        `u${String(i)}-${id}@example.test`,
      ]);
    }
  });
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('is the user\u2019s own: listed and counted for the owner only', async () => {
    const mine = await app.withUserTx(a, (tx) =>
      insertCompanyPage(tx, { userId: a, company: 'Acme', url: 'https://acme.example/jobs' }),
    );
    await app.withUserTx(b, (tx) =>
      insertCompanyPage(tx, { userId: b, company: 'Other', url: 'https://other.example/jobs' }),
    );
    expect(mine).toMatchObject({ state: 'pending', reason: null, decidedAt: null });
    expect((await app.withUserTx(a, (tx) => listCompanyPages(tx))).map((r) => r.company)).toEqual([
      'Acme',
    ]);
    expect(await app.withUserTx(a, (tx) => countPendingCompanyPages(tx))).toBe(1);
  });

  it('refuses a row for another user, and gives the app no way to change an outcome', async () => {
    await expect(
      app.withUserTx(a, (tx) =>
        insertCompanyPage(tx, { userId: b, company: 'Forged', url: 'https://x.example' }),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    await expect(
      app.withUserTx(a, (tx) => decideCompanyPage(tx, randomUUID(), { state: 'added' })),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  it('lets a discovery worker claim across users and write each outcome once', async () => {
    const pending = await worker.withSystemTx(
      { scope: 'discovery', reason: 'claim company pages', trace: testTraceOrigin() },
      (tx) => claimCompanyPages(tx, 10),
    );
    expect(pending.map((r) => r.company).sort()).toEqual(['Acme', 'Other']);
    const first = pending.find((r) => r.company === 'Acme');
    const second = pending.find((r) => r.company === 'Other');
    const done = await worker.withSystemTx(
      { scope: 'discovery', reason: 'decide', trace: testTraceOrigin() },
      async (tx) => [
        await decideCompanyPage(tx, first?.id ?? '', { state: 'added' }),
        await decideCompanyPage(tx, first?.id ?? '', { state: 'rejected', reason: 'no_jobs' }),
        await decideCompanyPage(tx, second?.id ?? '', { state: 'rejected', reason: 'no_jobs' }),
      ],
    );
    expect(done).toEqual([true, false, true]);
    const rows = await app.withUserTx(a, (tx) => listCompanyPages(tx));
    expect(rows[0]).toMatchObject({ state: 'added', reason: null });
    expect(rows[0]?.decidedAt).toBeInstanceOf(Date);
    const other = await app.withUserTx(b, (tx) => listCompanyPages(tx));
    expect(other[0]).toMatchObject({ state: 'rejected', reason: 'no_jobs' });
    expect(await app.withUserTx(a, (tx) => countPendingCompanyPages(tx))).toBe(0);
  });

  it('gives the app no way to insert an outcome of its own', async () => {
    await expect(
      app.withUserTx(a, (tx) =>
        tx.execute(
          sql`INSERT INTO company_page_requests (user_id, company, url, state, decided_at) VALUES (${a}, 'Self', 'https://self.example', 'added', now())`,
        ),
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
  });

  it('a discovery-scope connection can read and update across users but never insert or delete', async () => {
    const run = (statement: ReturnType<typeof sql>) =>
      worker.withSystemTx(
        { scope: 'discovery', reason: 'policy check', trace: testTraceOrigin() },
        (tx) => tx.execute(statement),
      );
    await expect(
      run(
        sql`INSERT INTO company_page_requests (user_id, company, url) VALUES (${a}, 'Z', 'https://z.example')`,
      ),
    ).rejects.toMatchObject({ cause: { code: '42501' } });
    const del = await run(sql`DELETE FROM company_page_requests`);
    expect(del.rowCount ?? 0).toBe(0);
    expect((await run(sql`SELECT 1 FROM company_page_requests`)).rows.length).toBeGreaterThan(0);
  });

  it('keeps a reason with a refusal and none otherwise (database check)', async () => {
    await expect(
      tdb.pool.query(
        "INSERT INTO company_page_requests (user_id, company, url, state) VALUES ($1, 'X', 'https://x.example', 'rejected')",
        [a],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('is removed with the account', async () => {
    await tdb.pool.query('DELETE FROM users WHERE id = $1', [b]);
    const left = await tdb.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM company_page_requests WHERE user_id = $1',
      [b],
    );
    expect(left.rows[0]?.n).toBe('0');
  });
});
