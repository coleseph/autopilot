/**
 * T-953 part 2d: the watcher's definers refuse any host but the register's, a second change moves an open
 * task's new hash, and the overdue read lists tasks open for the alarm window. Real logins.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import {
  termsWatchLast,
  termsWatchOpenTask,
  termsWatchOverdue,
  termsWatchRecord,
} from './terms-watch.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const URL_A = 'https://www.lever.co/legal/terms-of-service';
const H = (c: string) => c.repeat(64);
const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n));

async function sqlState(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? 'unknown';
  }
}

const draft = (over: Record<string, unknown> = {}) => ({
  url: URL_A,
  kind: 'changed' as const,
  entries: ['lever'],
  oldHash: H('a'),
  newHash: H('b'),
  openedAt: day(0),
  ...over,
});

describe.skipIf(DATABASE_URL === undefined)('T-953 terms watcher alarm and host check', () => {
  let tdb: TestDatabase;
  let worker: Database;
  let app: Database;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    worker = await loginDatabase(tdb, 'worker');
    app = await loginDatabase(tdb, 'app');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('T-953 AC 4: every watcher function refuses a host that is not on the register', async () => {
    const hosts = [
      'https://evil.example/terms',
      'https://www.lever.co.evil.example/terms',
      'https://www.lever.co@evil.example/terms',
      'https://evil.example/www.lever.co/terms',
      'https://www.lever.co:8443/terms',
      'https://localhost/terms',
    ];
    for (const url of hosts) {
      expect(await sqlState(() => worker.transaction((t) => termsWatchLast(t, url)))).toBe('22023');
      expect(
        await sqlState(() =>
          worker.transaction((t) =>
            termsWatchRecord(t, {
              url,
              httpStatus: 200,
              textHash: H('c'),
              text: 't',
              fetchedAt: day(0),
            }),
          ),
        ),
      ).toBe('22023');
      expect(
        await sqlState(() => worker.transaction((t) => termsWatchOpenTask(t, draft({ url })))),
      ).toBe('22023');
    }
    expect(await sqlState(() => worker.transaction((t) => termsWatchLast(t, URL_A)))).toBeNull();
  });

  it('T-953 AC 4: a second change moves the open task to the newest hash and opens no new one', async () => {
    expect(await worker.transaction((t) => termsWatchOpenTask(t, draft()))).toBe(true);
    expect(await worker.transaction((t) => termsWatchOpenTask(t, draft({ newHash: H('c') })))).toBe(
      false,
    );
    const rows = await tdb.pool.query<{ new_hash: string; n: string }>(
      `SELECT max(new_hash) AS new_hash, count(*) AS n FROM terms_review_tasks WHERE url = $1 AND kind = 'changed'`,
      [URL_A],
    );
    expect(rows.rows[0]).toEqual({ new_hash: H('c'), n: '1' });
  });

  it('T-953 AC 4: another kind of task keeps its hash when it is raised again', async () => {
    const u = draft({ kind: 'unreachable', oldHash: null, newHash: H('d'), openedAt: day(1) });
    expect(await worker.transaction((t) => termsWatchOpenTask(t, u))).toBe(true);
    expect(await worker.transaction((t) => termsWatchOpenTask(t, { ...u, newHash: H('e') }))).toBe(
      false,
    );
    const rows = await tdb.pool.query<{ new_hash: string }>(
      `SELECT new_hash FROM terms_review_tasks WHERE url = $1 AND kind = 'unreachable'`,
      [URL_A],
    );
    expect(rows.rows[0]?.new_hash).toBe(H('d'));
  });

  it('T-953 AC 4: the overdue read lists open tasks of 14 days or more, oldest first', async () => {
    const at = (n: number) => day(n);
    expect((await worker.transaction((t) => termsWatchOverdue(t, at(13), 14))).length).toBe(0);
    const late = await worker.transaction((t) => termsWatchOverdue(t, at(14), 14));
    expect(late.map((r) => r.kind)).toEqual(['changed']);
    expect(late[0]?.openedAt).toEqual(day(0));
    const both = await worker.transaction((t) => termsWatchOverdue(t, at(15), 14));
    expect(both.map((r) => r.kind)).toEqual(['changed', 'unreachable']);
  });

  it('T-953 AC 4: a bad window or caller is refused', async () => {
    expect(await sqlState(() => worker.transaction((t) => termsWatchOverdue(t, day(40), 0)))).toBe(
      '22023',
    );
    expect(
      await sqlState(() => worker.transaction((t) => termsWatchOverdue(t, day(40), 400))),
    ).toBe('22023');
    expect(await sqlState(() => app.transaction((t) => termsWatchOverdue(t, day(40), 14)))).toBe(
      '42501',
    );
  });
});
