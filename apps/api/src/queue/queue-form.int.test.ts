/**
 * T-821 AC 4 at the queue API, against real Postgres 16: a job whose application form the crawl is
 * still reading says so in the list, cannot be accepted, and moves to the front of the detail
 * queue for this user only. Skipped when DATABASE_URL is unset.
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

const A = randomUUID();

describe.skipIf(DATABASE_URL === undefined)(
  'T-821 the queue and unread forms (real Postgres)',
  () => {
    let tdb: TestDatabase;
    let data: DataAccess;
    let app: FastifyInstance;
    const q = <T extends object = Record<string, unknown>>(text: string, args: unknown[] = []) =>
      tdb.pool.query<T>(text, args);
    const one = async (text: string, args: unknown[] = []) =>
      (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';
    const call = (user: string, method: 'GET' | 'POST', url: string) =>
      app.inject({ method, url, headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' } });
    const profile = (user: string, name: string, dailyCap: number) =>
      one(
        `INSERT INTO profiles (user_id, name, is_default, daily_cap, weekly_cap, fit_threshold)
       VALUES ($1, $2, false, $3, 100, 70) RETURNING id`,
        [user, name, dailyCap],
      );
    /** A scored match on a fresh job with its own company and board. */
    const match = async (user: string, profileId: string, o: { fit: number }) => {
      const tag = randomUUID().slice(0, 8);
      const companyId = await one('INSERT INTO companies (name) VALUES ($1) RETURNING id', [
        `Co ${tag}`,
      ]);
      const boardId = await one(
        "INSERT INTO company_boards (ats, slug, confirmed_via) VALUES ('greenhouse', $1, 'import') RETURNING id",
        [`b-${tag}`],
      );
      const jobId = await one(
        `INSERT INTO jobs (title, company_id, board_id, posted_at, first_seen_at, last_seen_at,
                         terms_flags, enrich_status)
       VALUES ($1, $2, $3, now() - interval '1 day', now(), now(), $4, 'done') RETURNING id`,
        [`Job ${tag}`, companyId, boardId, JSON.stringify(TEST_TERMS_FLAGS)],
      );
      return one(
        `INSERT INTO matches (user_id, profile_id, job_id, score, status, lane, lane_reasons, policy_version)
       VALUES ($1, $2, $3, $4, 'scored', 'one_tap', ARRAY['form_not_checked'], 'lane-v1') RETURNING id`,
        [user, profileId, jobId, o.fit],
      );
    };
    const paidUser = async (id: string): Promise<void> => {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${id}`,
        `${id}@x.test`,
      ]);
      await q(
        `INSERT INTO entitlements (user_id, plan_key, catalog_version, daily_cap, weekly_cap,
                                 voice_minutes_month, agent_drafts_week, stripe_subscription_id, source)
       VALUES ($1, 'pro', 1, 25, 100, 300, 20, $2, 'stripe')`,
        [id, `sub_test_${id}`],
      );
    };

    beforeAll(async () => {
      tdb = await createTestDatabase();
      data = await loginDataAccess(tdb, 'app', { max: 6 });
      await paidUser(A);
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

    it('T-821 AC 4: a job whose form is still being read says so, cannot be accepted, and moves to the front', async () => {
      const u = randomUUID();
      await paidUser(u);
      const p = await profile(u, 'Forms', 10);
      const jobOf = async (m: string) => one('SELECT job_id AS id FROM matches WHERE id = $1', [m]);
      const queued = async (m: string, state: string, reason: string) => {
        const job = await jobOf(m);
        await q(
          `INSERT INTO posting_detail_queue (job_id, board_id, crawl_lane, host_key, detail_ref,
           listing_hash, reason, state, priority, queued_at, claim_at, lease_seq)
         SELECT j.id, j.board_id, 'ats_feed', 'greenhouse', '{"v":1,"slug":"s","id":"1"}', 'h',
                $2, $3, 1, now(), now(), nextval('posting_detail_lease_seq')
           FROM jobs j WHERE j.id = $1`,
          [job, reason, state],
        );
        return job;
      };
      const reading = await match(u, p, { fit: 95 });
      const givenUp = await match(u, p, { fit: 90 });
      const gone = await match(u, p, { fit: 88 });
      const plain = await match(u, p, { fit: 86 });
      const readingJob = await queued(reading, 'waiting', 'new');
      await queued(givenUp, 'given_up', 'changed');
      await queued(gone, 'gone', 'new');
      // Somebody else's job that is also being read: this user's view must not move it.
      const other = await match(A, await profile(A, 'Other forms', 10), { fit: 95 });
      const otherJob = await queued(other, 'waiting', 'new');
      const priority = async (job: string) =>
        (
          await q<{ priority: number }>(
            'SELECT priority FROM posting_detail_queue WHERE job_id = $1',
            [job],
          )
        ).rows[0]?.priority;

      const listed = await call(u, 'GET', `/v1/profiles/${p}/queue`);
      expect(listed.json()).toMatchObject({ items: expect.any(Array) as unknown });
      const list = listed.json<{ items: { matchId: string; formState: string }[] }>();
      const state = new Map(list.items.map((i) => [i.matchId, i.formState]));
      expect(state.get(reading)).toBe('reading');
      expect(state.get(givenUp)).toBe('on_page');
      expect(state.get(gone)).toBe('gone');
      expect(state.get(plain)).toBe('on_page');
      // Looking at the queue asked the crawl to read this form first, and only this user's.
      expect(await priority(readingJob)).toBe(0);
      expect(await priority(otherJob)).toBe(1);

      const refused = await call(u, 'POST', `/v1/queue/${reading}/accept`);
      expect(refused.statusCode).toBe(409);
      expect(refused.json<{ error: { details: { code: string }[] } }>().error.details).toEqual([
        { path: 'job', code: 'form_being_read' },
      ]);
      const closed = await call(u, 'POST', `/v1/queue/${gone}/accept`);
      expect(closed.statusCode).toBe(409);
      expect(closed.json<{ error: { details: { code: string }[] } }>().error.details).toEqual([
        { path: 'job', code: 'posting_gone' },
      ]);
      const apps = await q('SELECT 1 FROM applications WHERE user_id = $1', [u]);
      expect(apps.rows).toHaveLength(0);

      // A form the crawl gave up on is applied to on the page, as for a system with no form API.
      expect((await call(u, 'POST', `/v1/queue/${givenUp}/accept`)).statusCode).toBe(200);
      // Once the detail is read the row is gone and the job can be accepted.
      await q('DELETE FROM posting_detail_queue WHERE job_id = $1', [readingJob]);
      expect((await call(u, 'POST', `/v1/queue/${reading}/accept`)).statusCode).toBe(200);
    });
    it('a view never waits for a queue row that someone else holds', async () => {
      const u = randomUUID();
      await paidUser(u);
      const p = await profile(u, 'Held', 10);
      const m = await match(u, p, { fit: 95 });
      const job = await one('SELECT job_id AS id FROM matches WHERE id = $1', [m]);
      await q(
        `INSERT INTO posting_detail_queue (job_id, board_id, crawl_lane, host_key, detail_ref,
           listing_hash, reason, state, priority, queued_at, claim_at, lease_seq)
         SELECT j.id, j.board_id, 'ats_feed', 'greenhouse', '{"v":1,"slug":"s","id":"1"}', 'h',
                'new', 'waiting', 1, now(), now(), nextval('posting_detail_lease_seq')
           FROM jobs j WHERE j.id = $1`,
        [job],
      );
      // A detail commit (or another person's view) holds the row.
      const holder = await tdb.pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM posting_detail_queue WHERE job_id = $1 FOR UPDATE', [
          job,
        ]);
        const late = new Promise<'waited'>((resolve) => {
          setTimeout(() => {
            resolve('waited');
          }, 3000).unref();
        });
        const got = await Promise.race([call(u, 'GET', `/v1/profiles/${p}/queue`), late]);
        if (got === 'waited') throw new Error('the view waited for the held row');
        expect(got.statusCode).toBe(200);
        expect(got.json<{ items: { formState: string }[] }>().items).toMatchObject([
          { formState: 'reading' },
        ]);
      } finally {
        await holder.query('ROLLBACK');
        holder.release();
      }
    });
  },
);
