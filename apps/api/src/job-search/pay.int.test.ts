/**
 * T-961 part 3, W2 review points on real Postgres: a posting that states only a minimum counts for
 * the pay filter and the pay sort, the pay sort never mixes currencies, and filters that only make
 * sense together are refused. A null byte in the text is refused by the contract (unit test below).
 */
import { AppError, JobSearchQuery, type JobSearchPort } from '@autopilot/contracts';
import { backfillRolesBatch, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { currentOrigin } from '@autopilot/observability';
import { originHook, originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createJobSearchService } from './service.js';

const it = originIt(vitestIt);
const KEYS = { cursor: Buffer.alloc(32, 7), filter: Buffer.alloc(32, 9) };
const A = randomUUID();

describe('T-961 search text (contract)', () => {
  vitestIt('refuses control characters, a null byte first, and keeps ordinary text', () => {
    for (const q of ['a\u0000b', 'a\u0001b', 'a\u007fb', 'a\nb']) {
      expect(JobSearchQuery.safeParse({ q }).success, JSON.stringify(q)).toBe(false);
    }
    expect(JobSearchQuery.safeParse({ q: 'senior c++ engineer, remote' }).success).toBe(true);
  });
});

describe.skipIf(DATABASE_URL === undefined)('T-961 pay in search', () => {
  let tdb: TestDatabase;
  let app: DataAccess;
  let worker: DataAccess;
  let svc: JobSearchPort;
  let company: string;
  let board: string;
  const q = (text: string, args: unknown[] = []) => tdb.pool.query<{ id: string }>(text, args);
  const one = async (text: string, args: unknown[] = []) => (await q(text, args)).rows[0]?.id ?? '';
  const job = (title: string, min: number | null, max: number | null, currency = 'USD') =>
    one(
      `INSERT INTO jobs (company_id, board_id, external_id, title, normalized_title, location,
                         description_text, remote_type, comp_min, comp_max, comp_currency,
                         comp_period, comp_source, first_seen_at, last_seen_at, terms_flags,
                         content_changed_at)
       VALUES ($1, $2, $3, $4, lower($4), 'Austin, TX', 'We build pyx things.', 'onsite', $5, $6, $7,
               'year', 'ats', now(), now(), $8::jsonb, now()) RETURNING id`,
      [company, board, randomUUID(), title, min, max, currency, JSON.stringify(TEST_TERMS_FLAGS)],
    );
  const titles = async (input = {}) =>
    (
      await app.withUserTx(A, (tx) => svc.search({ q: 'pyx', ...input }, { userId: A, tx }))
    ).results.map((r) => r.title);

  beforeAll(
    originHook(async () => {
      tdb = await createTestDatabase();
      app = await loginDataAccess(tdb, 'app');
      worker = await loginDataAccess(tdb, 'worker', { max: 2 });
      svc = createJobSearchService(KEYS);
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        A,
        `w_${A.slice(0, 6)}`,
        'a@x.test',
      ]);
      company = await one(`INSERT INTO companies (name) VALUES ('Acme Pay') RETURNING id`);
      board = await one(
        `INSERT INTO company_boards (ats, slug, company_id, confirmed_via) VALUES ('greenhouse','pyx',$1,'import') RETURNING id`,
        [company],
      );
      await job('Pyx From 250k', 250_000, null);
      await job('Pyx Range', 100_000, 200_000);
      await job('Pyx Yen', 5_000_000, 9_000_000, 'JPY');
      await job('Pyx Unstated', null, null);
      for (;;) {
        const n = await worker.withSystemTx(
          { scope: 'discovery', reason: 'test', trace: currentOrigin() },
          (t) => backfillRolesBatch(t, { limit: 50, traceId: currentOrigin().traceId }),
        );
        if (n === 0) break;
      }
    }),
  );
  afterAll(async () => {
    await app.close();
    await worker.close();
    await tdb.drop();
  });

  it('a posting that states only a minimum passes the pay filter', async () => {
    expect(await titles({ minPay: 120_000 })).toEqual(
      expect.arrayContaining(['Pyx From 250k', 'Pyx Range']),
    );
    expect(await titles({ minPay: 220_000 })).toEqual(['Pyx From 250k']);
  });

  it('the pay sort ranks the minimum-only posting by its figure, in one currency, others last', async () => {
    expect(await titles({ sort: 'pay' })).toEqual([
      'Pyx From 250k',
      'Pyx Range',
      // Yen and unstated pay come after every dollar figure, by role id.
      expect.stringMatching(/^Pyx (Yen|Unstated)$/),
      expect.stringMatching(/^Pyx (Yen|Unstated)$/),
    ]);
    expect((await titles({ sort: 'pay', payCurrency: 'JPY' }))[0]).toBe('Pyx Yen');
  });

  it('a pay walk with the currency chosen keeps its cursor for that search only', async () => {
    const page = await app.withUserTx(A, (tx) =>
      svc.search({ q: 'pyx', sort: 'pay', limit: 1 }, { userId: A, tx }),
    );
    expect(page.next).not.toBeNull();
    const other = app.withUserTx(A, (tx) =>
      svc.search(
        { q: 'pyx', sort: 'pay', payCurrency: 'JPY', limit: 1, cursor: page.next ?? '' },
        { userId: A, tx },
      ),
    );
    await expect(other).rejects.toBeInstanceOf(AppError);
  });

  it('a remote country needs the remote filter', async () => {
    const bare = svc.search({ q: 'pyx', remoteCountry: ['US'] }, { userId: A, tx: {} });
    await expect(bare).rejects.toMatchObject({ code: 'invalid_request' });
    const ok = await app.withUserTx(A, (tx) =>
      svc.search({ q: 'pyx', remote: ['remote'], remoteCountry: ['US'] }, { userId: A, tx }),
    );
    expect(ok.results).toEqual([]);
  });
});
