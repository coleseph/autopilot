/**
 * T-951 API against real Postgres: a user adds a careers page. The API records it (pending), refuses
 * at once what needs no fetch (not https, LinkedIn, Indeed, Glassdoor), caps what waits, shows only the
 * owner's own requests and writes one audit row that never carries the address. It never fetches.
 */
import { randomUUID } from 'node:crypto';
import { MAX_COMPANY_PAGES, MAX_PENDING_COMPANY_PAGES } from '@autopilot/contracts';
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
import { createCompanyPagesService } from './service';

const A = randomUUID();
const B = randomUUID();

interface View {
  id: string;
  company: string;
  url: string;
  state: string;
  reason: string | null;
}

describe.skipIf(DATABASE_URL === undefined)('T-951 company pages (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const add = (user: string, company: string, url: string) =>
    call(user, 'POST', '/v1/company-pages', { company, url });

  beforeAll(async () => {
    installTestTracer();
    tdb = await createTestDatabase();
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
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        profiles: createProfilesService(),
        companyPages: createCompanyPagesService(),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web',
                    csrfToken: 'csrf-1',
                    sid: 'sid-pages',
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

  it('records a page as pending, lists it for its owner only, and audits without the address', async () => {
    const res = await add(A, 'Acme', 'https://acme.example/careers#top');
    expect(res.statusCode, res.body).toBe(200);
    const made = res.json<View>();
    expect(made).toMatchObject({
      company: 'Acme',
      url: 'https://acme.example/careers',
      state: 'pending',
      reason: null,
    });
    const mine = (await call(A, 'GET', '/v1/company-pages')).json<{ requests: View[] }>();
    expect(mine.requests.map((r) => r.id)).toEqual([made.id]);
    expect(
      (await call(B, 'GET', '/v1/company-pages')).json<{ requests: View[] }>().requests,
    ).toEqual([]);
    const audit = await tdb.pool.query<{ target_type: string; target_id: string; reason: string }>(
      "SELECT target_type, target_id, reason FROM audit_events WHERE action = 'company_page.request'",
    );
    expect(audit.rows).toEqual([
      { target_type: 'company_page', target_id: made.id, reason: 'user_request' },
    ]);
    expect(JSON.stringify(audit.rows)).not.toContain('acme.example');
  });

  it('T-951 AC 3: refuses LinkedIn, Indeed, Glassdoor and non-https addresses at once, and stores no row for them', async () => {
    for (const [url, reason] of [
      ['https://www.linkedin.com/company/acme/jobs', 'aggregator'],
      ['https://uk.indeed.com/cmp/Acme', 'aggregator'],
      ['https://www.glassdoor.com/Jobs/acme.htm', 'aggregator'],
      ['http://acme.example/careers', 'invalid_url'],
      ['https://user:pw@acme.example/careers', 'invalid_url'],
      ['not a url', 'invalid_url'],
    ] as const) {
      const res = await add(B, 'Nope', url);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<View>()).toMatchObject({ state: 'rejected', reason });
    }
    const pending = await tdb.pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM company_page_requests WHERE user_id = $1 AND state = 'pending'",
      [B],
    );
    expect(pending.rows[0]?.n).toBe('0');
    const stored = await tdb.pool.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM company_page_requests WHERE user_id = $1',
      [B],
    );
    expect(stored.rows[0]?.n).toBe('0');
  });

  it('holds back a user with too many pages waiting, and a refused page does not count', async () => {
    for (let i = 1; i < MAX_PENDING_COMPANY_PAGES; i += 1) {
      expect((await add(A, `C${String(i)}`, `https://c${String(i)}.example/jobs`)).statusCode).toBe(
        200,
      );
    }
    const over = await add(A, 'Too many', 'https://over.example/jobs');
    expect(over.statusCode).toBe(429);
    expect((await add(A, 'Refused', 'https://www.indeed.com/x')).statusCode).toBe(200);
    expect((await add(B, 'Fine', 'https://fine.example/jobs')).statusCode).toBe(200);
  });

  it('keeps no credentials or query of an address, kept or refused', async () => {
    await add(B, 'Creds', 'https://user:pw@acme.example/careers?token=abc#x');
    await add(B, 'Query', 'https://q.example/jobs?session=abc#frag');
    const rows = await tdb.pool.query<{ url: string }>(
      'SELECT url FROM company_page_requests WHERE user_id = $1',
      [B],
    );
    const all = rows.rows.map((r) => r.url).join(' ');
    expect(all).not.toMatch(/pw|token|session|frag/u);
    expect(all).toContain('https://q.example/jobs');
  });

  it('counts waiting and added pages together against the per-user cap, one user at a time', async () => {
    await tdb.pool.query('DELETE FROM company_page_requests WHERE user_id = $1', [A]);
    for (let i = 0; i < MAX_COMPANY_PAGES; i += 1)
      await tdb.pool.query(
        "INSERT INTO company_page_requests (user_id, company, url, state, decided_at) VALUES ($1, 'x', $2, 'added', now())",
        [A, `https://added${String(i)}.example/jobs`],
      );
    expect((await add(A, 'One more', 'https://more.example/jobs')).statusCode).toBe(429);
    const racing = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        add(B, `R${String(i)}`, `https://r${String(i)}.example/jobs`),
      ),
    );
    expect(racing.filter((r) => r.statusCode === 429).length).toBeGreaterThanOrEqual(1);
    const n = await tdb.pool.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM company_page_requests WHERE user_id = $1 AND state = 'pending'",
      [B],
    );
    expect(Number(n.rows[0]?.n)).toBeLessThanOrEqual(MAX_PENDING_COMPANY_PAGES);
  });

  it('rejects a body that is not exactly a company and an address', async () => {
    expect((await call(A, 'POST', '/v1/company-pages', { company: 'x' })).statusCode).toBe(400);
    expect(
      (
        await call(A, 'POST', '/v1/company-pages', {
          company: 'x',
          url: 'https://x.example',
          extra: 1,
        })
      ).statusCode,
    ).toBe(400);
    expect((await add(A, '   ', 'https://x.example')).statusCode).toBe(400);
  });
});
