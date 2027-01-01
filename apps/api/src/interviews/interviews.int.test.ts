/** T-506 interview queue routes against real Postgres: list, moves, ownership (404, never 403). Skipped when DATABASE_URL is unset. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { insertInterviewItem, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
  TEST_TERMS_FLAGS,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createInterviewsService } from './service';

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-506 interview queue (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let itemId = '';

  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    const ev = await tdb.pool.query<{ id: string }>(
      "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, 'm1', 'interview_scheduling') RETURNING id",
      [A],
    );
    itemId =
      (await data.withUserTx(A, (tx) =>
        insertInterviewItem(tx, {
          trace: testTraceOrigin(),
          userId: A,
          emailEventId: ev.rows[0]?.id ?? '',
          applicationId: null,
          schedulingUrl: 'https://calendly.com/x/30min',
          provider: 'calendly',
          senderVerified: true,
          replyBy: new Date('2026-12-22T23:59:59Z'),
        }),
      )) ?? '';
    const db: Database = {
      withUserTx: (u, fn) => data.withUserTx(u, (tx) => fn(tx)),
      ping: () => Promise.resolve(),
    };
    app = await buildApp(
      testDeps({
        db,
        interviews: createInterviewsService(),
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
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it("names the person's saved time zone on each item (T-847)", async () => {
    const zone = (): Promise<unknown> =>
      call(A, 'GET', '/v1/interviews').then(
        (r) => r.json<{ items: { timeZone: string | null }[] }>().items[0]?.timeZone,
      );
    expect(await zone()).toBeNull();
    await tdb.pool.query(
      "INSERT INTO user_settings (user_id, timezone) VALUES ($1, 'America/Los_Angeles')",
      [A],
    );
    expect(await zone()).toBe('America/Los_Angeles');
    await tdb.pool.query('DELETE FROM user_settings WHERE user_id = $1', [A]);
  });

  it('T-845 AC 2: the person sets the kind; another person gets 404; a bad kind is refused', async () => {
    const url = `/v1/interviews/${itemId}/kind`;
    expect((await call(B, 'POST', url, { kind: 'coding' })).statusCode).toBe(404);
    expect((await call(A, 'POST', url, { kind: 'mock' })).statusCode).toBe(400);
    const res = await call(A, 'POST', url, { kind: 'system_design' });
    expect(res.statusCode, res.body).toBe(200);
    const seen = (await call(A, 'GET', '/v1/interviews'))
      .json<{
        items: { id: string; kind?: string; kindSource?: string }[];
      }>()
      .items.find((i) => i.id === itemId);
    expect(seen).toMatchObject({ kind: 'system_design', kindSource: 'chosen' });
  });

  it('T-847 AC 3: the list carries the invitation details and the cancelled mark', async () => {
    const item = async () =>
      (
        await call(A, 'GET', '/v1/interviews').then((r) =>
          r.json<{ items: { id: string; cancelledAt?: string | null; invitation?: unknown }[] }>(),
        )
      ).items.find((i) => i.id === itemId);
    expect((await item())?.invitation).toBeNull();
    await tdb.pool.query(
      `INSERT INTO interview_invitations (user_id, interview_item_id, ical_uid, location, meeting_url, format, interviewers)
       VALUES ($1, $2, 'api-evt@cal.example', 'Room 4', 'https://meet.google.com/abc-defg-hij', 'video', ARRAY['Dana Recruiter'])`,
      [A, itemId],
    );
    await tdb.pool.query('UPDATE interview_items SET cancelled_at = now() WHERE id = $1', [itemId]);
    const seen = await item();
    expect(seen?.invitation).toMatchObject({
      location: 'Room 4',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      format: 'video',
      interviewers: ['Dana Recruiter'],
    });
    expect(seen?.cancelledAt).not.toBeNull();
    // Another person sees none of it.
    expect((await call(B, 'GET', '/v1/interviews')).json<{ items: unknown[] }>().items).toEqual([]);
    await tdb.pool.query('DELETE FROM interview_invitations WHERE user_id = $1', [A]);
    await tdb.pool.query('UPDATE interview_items SET cancelled_at = NULL WHERE id = $1', [itemId]);
  });

  it('lists only the caller own items, with the link and reply-by', async () => {
    const res = await call(A, 'GET', '/v1/interviews');
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<{ items: { id: string; schedulingUrl: string; status: string }[] }>();
    expect(body.items).toHaveLength(1);
    expect(body.items[0]).toMatchObject({
      id: itemId,
      schedulingUrl: 'https://calendly.com/x/30min',
      status: 'to_schedule',
    });
    expect((await call(B, 'GET', '/v1/interviews')).json<{ items: unknown[] }>().items).toEqual([]);
  });

  it('another user gets 404 on every id route, and nothing changes', async () => {
    for (const [path, body] of [
      ['schedule', { scheduledAt: '2026-12-30T15:00:00.000Z' }],
      ['link', { applicationId: randomUUID() }],
      ['thank-you', undefined],
      ['dismiss', undefined],
    ] as const)
      expect((await call(B, 'POST', `/v1/interviews/${itemId}/${path}`, body)).statusCode).toBe(
        404,
      );
    expect(
      (await call(A, 'GET', '/v1/interviews')).json<{ items: { status: string }[] }>().items[0]
        ?.status,
    ).toBe('to_schedule');
  });

  it('T-847 AC 1: the person links an interview to their own application, and only theirs', async () => {
    const one = async (text: string, values: unknown[] = []) =>
      (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id as string;
    const company = await one(
      "INSERT INTO companies (name, normalized_name) VALUES ('Acme', 'acme') RETURNING id",
    );
    const job = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Engineer', $1, $2::jsonb, 'h-link') RETURNING id",
      [company, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    const mine = await one(
      "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'greenhouse', 'queued') RETURNING id",
      [A, job],
    );
    const theirs = await one(
      "INSERT INTO applications (user_id, job_id, ats, state) VALUES ($1, $2, 'greenhouse', 'queued') RETURNING id",
      [B, job],
    );
    const path = `/v1/interviews/${itemId}/link`;
    expect((await call(A, 'POST', path, { applicationId: theirs })).statusCode).toBe(404);
    expect((await call(A, 'POST', path, { applicationId: 'nope' })).statusCode).toBe(400);
    const ok = await call(A, 'POST', path, { applicationId: mine });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ itemId, status: 'to_schedule' });
    const linked = (await call(A, 'GET', '/v1/interviews')).json<{
      items: { applicationId: string | null }[];
    }>().items[0];
    expect(linked?.applicationId).toBe(mine);
    const queued = await tdb.pool.query(
      "SELECT 1 FROM outbox WHERE topic = 'workflow.prep_pack' AND payload->>'interviewItemId' = $1",
      [itemId],
    );
    expect(queued.rows).toHaveLength(1);
  });

  it('thank-you before scheduling is a conflict; schedule then thank-you finishes the item', async () => {
    expect((await call(A, 'POST', `/v1/interviews/${itemId}/thank-you`)).statusCode).toBe(409);
    const s = await call(A, 'POST', `/v1/interviews/${itemId}/schedule`, {
      scheduledAt: '2026-12-30T15:00:00.000Z',
    });
    expect(s.statusCode, s.body).toBe(200);
    expect(s.json()).toEqual({ itemId, status: 'scheduled' });
    expect((await call(A, 'POST', `/v1/interviews/${itemId}/thank-you`)).json()).toEqual({
      itemId,
      status: 'done',
    });
    expect((await call(A, 'GET', '/v1/interviews')).json<{ items: unknown[] }>().items).toEqual([]);
    expect((await call(A, 'POST', `/v1/interviews/${itemId}/dismiss`)).statusCode).toBe(409);
  });

  it('rejects a malformed time', async () => {
    expect(
      (await call(A, 'POST', `/v1/interviews/${itemId}/schedule`, { scheduledAt: 'tomorrow' }))
        .statusCode,
    ).toBe(400);
  });

  it('pages with a cursor, caps the page size at 100 and refuses a forged cursor (T-727)', async () => {
    for (const n of [1, 2, 3]) {
      const ev = await tdb.pool.query<{ id: string }>(
        "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, $2, 'interview_scheduling') RETURNING id",
        [B, `page-${String(n)}`],
      );
      await data.withUserTx(B, (tx) =>
        insertInterviewItem(tx, {
          trace: testTraceOrigin(),
          userId: B,
          emailEventId: ev.rows[0]?.id ?? '',
          applicationId: null,
          schedulingUrl: `https://calendly.com/x/${String(n)}`,
          provider: 'calendly',
          senderVerified: true,
          replyBy: null,
        }),
      );
    }
    type Page = { items: { id: string }[]; nextCursor: string | null };
    const one = (await call(B, 'GET', '/v1/interviews?limit=2')).json<Page>();
    expect(one.items).toHaveLength(2);
    expect(one.nextCursor).not.toBeNull();
    const two = (
      await call(
        B,
        'GET',
        `/v1/interviews?limit=2&cursor=${encodeURIComponent(one.nextCursor ?? '')}`,
      )
    ).json<Page>();
    expect(two.items).toHaveLength(1);
    expect(two.nextCursor).toBeNull();
    const ids = [...one.items, ...two.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(3);
    expect((await call(B, 'GET', '/v1/interviews?limit=101')).statusCode).toBe(400);
    expect((await call(B, 'GET', '/v1/interviews?cursor=bm90LW1pbmU')).statusCode).toBe(400);
  });
});
