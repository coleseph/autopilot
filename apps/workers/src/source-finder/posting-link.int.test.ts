/**
 * T-971 on real Postgres: the posting-link finder reads declined submissions in the order they were
 * decided, so a request decided after a newer one was read is still read (second review of part 2).
 */
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { runPostingLinkFinder } from './index.js';

const it = originIt(vitestIt);

describe.skipIf(DATABASE_URL === undefined)('the posting-link finder and late decisions', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let user: string;
  const fetcher = () => Promise.reject(new Error('the posting-link finder makes no request'));
  const keys = async () =>
    (
      await tdb.pool.query<{ key: string }>(
        'SELECT source_key AS key FROM source_candidates ORDER BY source_key COLLATE "C"',
      )
    ).rows.map((r) => r.key);

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 2 });
    const u = await tdb.pool.query<{ id: string }>(
      "INSERT INTO users (workos_user_id, email) VALUES ('wos-late', 'late@example.test') RETURNING id",
    );
    user = u.rows[0]?.id ?? '';
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('a request decided after a newer one was read is read by the next run; a fresh decision waits a minute', async () => {
    const ask = async (slug: string): Promise<string> => {
      const r = await tdb.pool.query<{ id: string }>(
        `INSERT INTO company_page_requests (user_id, company, url)
         VALUES ($1, 'Typed', $2) RETURNING id`,
        [user, `https://jobs.lever.co/${slug}`],
      );
      return r.rows[0]?.id ?? '';
    };
    const decide = (id: string, ago: string) =>
      tdb.pool.query(
        `UPDATE company_page_requests
            SET state = 'rejected', reason = 'not_a_board', decided_at = now() - $2::interval
          WHERE id = $1`,
        [id, ago],
      );
    const older = await ask('asked-first');
    const newer = await ask('asked-second');
    await decide(newer, '10 minutes');
    const first = await runPostingLinkFinder({ data, fetcher });
    expect(first).toMatchObject({ stop: 'done', proposed: 1 });
    // The older request is decided only now, after the newer one was read.
    await decide(older, '5 minutes');
    const fresh = await ask('just-decided');
    await decide(fresh, '5 seconds');
    const second = await runPostingLinkFinder({ data, fetcher });
    expect(second).toMatchObject({ stop: 'done', proposed: 1 });
    expect(await keys()).toEqual(['ats:lever:asked-first', 'ats:lever:asked-second']);
    await decide(fresh, '2 minutes');
    await runPostingLinkFinder({ data, fetcher });
    expect(await keys()).toContain('ats:lever:just-decided');
  });
});
