/**
 * T-953 part 2b: the terms watcher's three definer functions, on real logins. The workers' login may
 * call them and nothing else of the terms tables; the app and support logins may not call them at all.
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from './client.js';
import { termsWatchLast, termsWatchOpenTask, termsWatchRecord } from './terms-watch.js';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDatabase,
  type TestDatabase,
} from './__tests__/db.js';

const URL_A = 'https://www.lever.co/legal/terms-of-service';
const H = (c: string) => c.repeat(64);

async function sqlState(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code ?? 'unknown';
  }
}

describe.skipIf(DATABASE_URL === undefined)('T-953 terms watcher functions (database)', () => {
  let tdb: TestDatabase;
  let worker: Database;
  let app: Database;
  let support: Database;
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1 + n));

  beforeAll(async () => {
    tdb = await createTestDatabase();
    worker = await loginDatabase(tdb, 'worker');
    app = await loginDatabase(tdb, 'app');
    support = await loginDatabase(tdb, 'support');
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('keeps the newest 12 fetches of a page and, always, the newest good one', async () => {
    await worker.transaction((t) =>
      termsWatchRecord(t, {
        url: URL_A,
        httpStatus: 200,
        textHash: H('a'),
        text: 'old good',
        fetchedAt: at(0),
      }),
    );
    for (let i = 1; i <= 14; i += 1)
      await worker.transaction((t) =>
        termsWatchRecord(t, {
          url: URL_A,
          httpStatus: 503,
          textHash: null,
          text: null,
          fetchedAt: at(i),
        }),
      );
    const rows = await tdb.pool.query<{ n: string; good: string }>(
      'SELECT count(*) AS n, count(text_hash) AS good FROM terms_page_snapshots WHERE url = $1',
      [URL_A],
    );
    expect(rows.rows[0]).toEqual({ n: '13', good: '1' });
    const last = await worker.transaction((t) => termsWatchLast(t, URL_A));
    expect(last).toEqual({ lastHash: H('a'), failuresInARow: 3 });
  });

  it('a page never fetched has no hash and no failures', async () => {
    expect(
      await worker.transaction((t) => termsWatchLast(t, 'https://www.ashbyhq.com/terms')),
    ).toEqual({ lastHash: null, failuresInARow: 0 });
  });

  it('opens at most one task per page and kind until it is closed', async () => {
    const draft = {
      url: URL_A,
      kind: 'changed' as const,
      entries: ['lever'],
      oldHash: H('a'),
      newHash: H('b'),
      openedAt: at(20),
    };
    expect(await worker.transaction((t) => termsWatchOpenTask(t, draft))).toBe(true);
    expect(await worker.transaction((t) => termsWatchOpenTask(t, draft))).toBe(false);
    expect(
      await worker.transaction((t) => termsWatchOpenTask(t, { ...draft, kind: 'unreachable' })),
    ).toBe(true);
  });

  it('refuses a bad url, hash, status, kind or entry list', async () => {
    const bad = (fn: () => Promise<unknown>) => sqlState(fn);
    expect(
      await bad(() => worker.transaction((t) => termsWatchLast(t, 'http://www.lever.co/x'))),
    ).toBe('22023');
    expect(
      await bad(() =>
        worker.transaction((t) =>
          termsWatchRecord(t, {
            url: URL_A,
            httpStatus: 200,
            textHash: 'nope',
            text: 't',
            fetchedAt: at(1),
          }),
        ),
      ),
    ).toBe('22023');
    expect(
      await bad(() =>
        worker.transaction((t) =>
          termsWatchRecord(t, {
            url: URL_A,
            httpStatus: 999,
            textHash: null,
            text: null,
            fetchedAt: at(1),
          }),
        ),
      ),
    ).toBe('22023');
    expect(
      await bad(() =>
        worker.transaction((t) =>
          termsWatchRecord(t, {
            url: URL_A,
            httpStatus: 200,
            textHash: H('c'),
            text: null,
            fetchedAt: at(1),
          }),
        ),
      ),
    ).toBe('22023');
    expect(
      await bad(() =>
        worker.transaction((t) =>
          termsWatchOpenTask(t, {
            url: URL_A,
            kind: 'bogus' as never,
            entries: ['x'],
            oldHash: null,
            newHash: null,
            openedAt: at(1),
          }),
        ),
      ),
    ).toBe('22023');
    expect(
      await bad(() =>
        worker.transaction((t) =>
          termsWatchOpenTask(t, {
            url: URL_A,
            kind: 'changed',
            entries: [],
            oldHash: null,
            newHash: null,
            openedAt: at(1),
          }),
        ),
      ),
    ).toBe('22023');
  });

  it('the app and support logins cannot call them, and the worker has no table access', async () => {
    for (const db of [app, support]) {
      expect(await sqlState(() => db.transaction((t) => termsWatchLast(t, URL_A)))).toBe('42501');
      expect(
        await sqlState(() =>
          db.transaction((t) =>
            termsWatchOpenTask(t, {
              url: URL_A,
              kind: 'changed',
              entries: ['x'],
              oldHash: null,
              newHash: null,
              openedAt: at(1),
            }),
          ),
        ),
      ).toBe('42501');
    }
    for (const t of ['terms_page_snapshots', 'terms_review_tasks'])
      expect(await sqlState(() => worker.execute(sql.raw(`SELECT * FROM ${t}`)))).toBe('42501');
    expect(
      await sqlState(() => worker.execute(sql`select staff_terms_confirmer(gen_random_uuid())`)),
    ).toBe('42501');
  });
});
