/**
 * T-962 Apply from a search result against real Postgres 16: the role finds the person's own
 * scored match (following merges), refuses with its own codes, skips flagged or reported copies
 * and closed ones, and never makes a match. Skipped when DATABASE_URL is unset.
 */
import { randomUUID } from 'node:crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createQueueService } from './service';

const B = randomUUID();
const C = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-962 Apply from a role (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const one = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const call = (user: string, method: 'GET' | 'POST', url: string) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
    });
  const profile = (user: string, name: string, dailyCap: number) =>
    one(
      `INSERT INTO profiles (user_id, name, is_default, daily_cap, weekly_cap, fit_threshold)
       VALUES ($1, $2, false, $3, 100, 70) RETURNING id`,
      [user, name, dailyCap],
    );

  /** A scored match on a fresh job with its own company and board. */
  const match = async (user: string, profileId: string, o: { fit?: number } = {}) => {
    const tag = randomUUID().slice(0, 8);
    const companyId = await one('INSERT INTO companies (name) VALUES ($1) RETURNING id', [
      `Co ${tag}`,
    ]);
    const boardId = await one(
      "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', $1, 'import') RETURNING id",
      [`b-${tag}`],
    );
    const posted = new Date(Date.now() - 86_400_000);
    const jobId = await one(
      `INSERT INTO jobs (title, company_id, board_id, posted_at, first_seen_at, last_seen_at,
                         terms_flags, enrich_status)
       VALUES ($1, $2, $3, $4, $4, $4, $5, 'done') RETURNING id`,
      [`Job ${tag}`, companyId, boardId, posted, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    return one(
      `INSERT INTO matches (user_id, profile_id, job_id, score, status, lane, lane_reasons, policy_version)
       VALUES ($1, $2, $3, $4, 'scored', 'one_tap', ARRAY['form_not_checked'], 'lane-v1') RETURNING id`,
      [user, profileId, jobId, o.fit ?? 85],
    );
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 8 });
    for (const [id, n] of [
      [B, 'b'],
      [C, 'c'],
    ] as const) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
      await q(
        `INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
                                   voice_minutes_month, agent_drafts_week, stripe_subscription_id, source)
         VALUES ($1, 'pro', 1, 25, 100, 300, 20, $2, 'stripe')`,
        [id, `sub_test_${id}`],
      );
    }
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        queue: createQueueService(),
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
  }, 60_000);
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('T-962 Apply from a search result takes the queue path and never makes a match', async () => {
    const p = await profile(C, 'apply', 5);
    const m = await match(C, p);
    const role = await one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    const merged = await one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    await q('UPDATE jobs SET role_id = $1 WHERE id = (SELECT job_id FROM matches WHERE id = $2)', [
      merged,
      m,
    ]);
    await q('UPDATE job_roles SET open = false, merged_into = $1 WHERE id = $2', [role, merged]);
    const url = (profileId: string, roleId: string) =>
      `/v1/profiles/${profileId}/roles/${roleId}/apply`;
    // A role with no match for this profile: refused, and no match row appears.
    const other = await one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    const before = (await q('SELECT count(*)::int AS n FROM matches')).rows[0];
    const refused = await call(C, 'POST', url(p, other));
    expect(refused.statusCode).toBe(409);
    expect(JSON.stringify(refused.json())).toContain('not_scored');
    expect((await q('SELECT count(*)::int AS n FROM matches')).rows[0]).toEqual(before);
    // Someone else's profile is not found.
    expect((await call(B, 'POST', url(p, role))).statusCode).toBe(404);
    // The match sits on a role merged into this one: the application is reserved from it.
    const ok = await call(C, 'POST', url(p, role));
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ created: boolean }>().created).toBe(true);
    const again = await call(C, 'POST', url(p, role));
    expect(again.json<{ created: boolean }>().created).toBe(false);
  });
  it('T-962 Apply from a search result skips a flagged or reported copy, as the queue does', async () => {
    const p = await profile(C, 'apply-safe', 5);
    const url = (roleId: string) => `/v1/profiles/${p}/roles/${roleId}/apply`;
    const copy = async (roleId: string, fit: number) => {
      const m = await match(C, p, { fit });
      await q(
        'UPDATE jobs SET role_id = $1 WHERE id = (SELECT job_id FROM matches WHERE id = $2)',
        [roleId, m],
      );
      return {
        m,
        job: await one('SELECT job_id AS id FROM matches WHERE id = $1', [m]),
      };
    };
    const flag = (job: string) =>
      q(
        `INSERT INTO posting_report_flags (job_id, report_count, auto_signals, auto_flagged_at, auto_content_hash)
         VALUES ($1, 0, ARRAY['payment_request'], now(), 'h')`,
        [job],
      );
    const newRole = () => one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    const code = (res: { json: () => unknown }) => JSON.stringify(res.json());

    // Only a flagged copy: refused with its own code, not "not scored".
    const flagged = await newRole();
    const f = await copy(flagged, 90);
    await flag(f.job);
    const a = await call(C, 'POST', url(flagged));
    expect(a.statusCode).toBe(409);
    expect(code(a)).toContain('not_offered');
    expect(code(a)).not.toContain('not_scored');
    // A reviewer clears the flag: the copy can be applied to.
    await q('UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1', [f.job]);
    expect((await call(C, 'POST', url(flagged))).statusCode).toBe(200);

    // Only a copy this person reported: refused the same way.
    const reported = await newRole();
    const r = await copy(reported, 90);
    await q("INSERT INTO posting_reports (user_id, job_id, reason) VALUES ($1, $2, 'scam')", [
      C,
      r.job,
    ]);
    expect(code(await call(C, 'POST', url(reported)))).toContain('not_offered');

    // One flagged and one good copy: the good one is taken, even with the lower fit.
    const mixed = await newRole();
    const bad = await copy(mixed, 95);
    const good = await copy(mixed, 80);
    await flag(bad.job);
    const ok = await call(C, 'POST', url(mixed));
    expect(ok.statusCode).toBe(200);
    expect(
      (
        await q<{ id: string }>('SELECT match_id AS id FROM applications WHERE match_id = $1', [
          good.m,
        ])
      ).rows,
    ).toHaveLength(1);
    expect((await q('SELECT 1 FROM applications WHERE match_id = $1', [bad.m])).rows).toHaveLength(
      0,
    );

    // A closed copy with the higher fit is not taken over an open one.
    const withClosed = await newRole();
    const closed = await copy(withClosed, 99);
    const open = await copy(withClosed, 70);
    await q('UPDATE jobs SET closed_at = now() WHERE id = $1', [closed.job]);
    expect((await call(C, 'POST', url(withClosed))).statusCode).toBe(200);
    expect((await q('SELECT 1 FROM applications WHERE match_id = $1', [open.m])).rows).toHaveLength(
      1,
    );
  });
  it('T-962 AC 3: each job says how it gets sent, read now, and never promises a send without an approval', async () => {
    const p = await profile(C, 'sentence', 5);
    await match(C, p);
    const read = (svc: ReturnType<typeof createQueueService>) =>
      data.withUserTx(C, (tx) => svc.list(tx, C, p, 10));
    // The hiring system has a fill adapter, but the person approved nothing and no route is open.
    const withAdapter = await read(createQueueService({ readyAdapters: new Set(['greenhouse']) }));
    expect(withAdapter.items.map((i) => i.sendHow)).toEqual(['fill_you_submit']);
    // No adapter for the system: we cannot fill it in.
    const without = await read(createQueueService());
    expect(without.items.map((i) => i.sendHow)).toEqual(['cannot_fill']);
    // The route answers the same through the API.
    const api = await call(C, 'GET', `/v1/profiles/${p}/queue`);
    expect(
      api.json<{ items: { sendHow: string }[] }>().items.every((i) => i.sendHow !== 'send_for_you'),
    ).toBe(true);
  });
  it('T-962 AC 5: Apply on a role whose other posting was already applied to says so and adds nothing', async () => {
    const p = await profile(C, 'apply-dup', 5);
    const role = await one('INSERT INTO job_roles DEFAULT VALUES RETURNING id');
    const copy = async (fit: number) => {
      const m = await match(C, p, { fit });
      await q(
        'UPDATE jobs SET role_id = $1 WHERE id = (SELECT job_id FROM matches WHERE id = $2)',
        [role, m],
      );
      return m;
    };
    const first = await copy(90);
    const second = await copy(80);
    const url = `/v1/profiles/${p}/roles/${role}/apply`;
    // The person applied to the lower posting from the queue, and dedupe then pointed it at the better one.
    expect((await call(C, 'POST', `/v1/queue/${second}/accept`)).statusCode).toBe(200);
    await q(
      `UPDATE jobs SET duplicate_of = (SELECT job_id FROM matches WHERE id = $1)
        WHERE id = (SELECT job_id FROM matches WHERE id = $2)`,
      [first, second],
    );
    const again = await call(C, 'POST', url);
    expect(again.statusCode).toBe(409);
    expect(JSON.stringify(again.json())).toContain('role_exists');
    expect((await q('SELECT 1 FROM applications WHERE match_id = $1', [first])).rows).toHaveLength(
      0,
    );
  });
});
