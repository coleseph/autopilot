/**
 * T-601 prep pack routes against real Postgres: reading a pack (needs link, none, built), the
 * regeneration request and its daily limit, story edits and hiding, ownership (404, never 403) and
 * audit rows. Skipped when DATABASE_URL is unset.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { insertInterviewItem, savePrepPack, upsertStories, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import type { Database } from '../deps';
import { createInterviewsService } from './service';

const A = randomUUID();
const B = randomUUID();
const Q1 = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-601 prep pack routes (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;
  let linked = '';
  let unlinked = '';
  let application = '';
  let storyId = '';
  let fact = '';

  const call = (user: string, method: string, url: string, body?: object) =>
    app.inject({
      method: method as 'GET',
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const one = async (text: string, args: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, args)).rows[0]?.id ?? '';
  const item = async (applicationId: string | null) => {
    const ev = await one(
      "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, $2, 'interview_scheduling') RETURNING id",
      [A, `m${randomUUID()}`],
    );
    return (
      (await data.withUserTx(A, (tx) =>
        insertInterviewItem(tx, {
          trace: testTraceOrigin(),
          userId: A,
          emailEventId: ev,
          applicationId,
          schedulingUrl: null,
          provider: null,
          senderVerified: false,
          replyBy: null,
        }),
      )) ?? ''
    );
  };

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
    application = await seedApplication(tdb.pool, { userId: A, state: 'queued' });
    linked = await item(application);
    unlinked = await item(null);
    const role = await one(
      "INSERT INTO experience_items (user_id, title) VALUES ($1, 'Engineer') RETURNING id",
      [A],
    );
    fact = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1, $2, 'Cut p99 latency by 40%', now()) RETURNING id",
      [A, role],
    );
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
    // The automatic first build is queued; this test plays the worker's part with a saved pack.
    [storyId = ''] = await data.withUserTx(A, (tx) =>
      upsertStories(tx, A, [
        {
          itemId: role,
          title: 'Latency work',
          competencies: ['technical_depth'],
          situation: null,
          task: null,
          action: 'Cut p99 latency by 40%.',
          result: null,
          factIds: [fact],
        },
      ]),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  const savePack = () =>
    data.withUserTx(A, (tx) =>
      savePrepPack(tx, A, {
        applicationId: application,
        interviewItemId: linked,
        stage: 'technical',
        status: 'ready',
        questions: {
          questions: [
            {
              id: Q1,
              key: 'pack:common-iq-01',
              text: 'Tell me about a hard bug.',
              kind: 'behavioral',
              competencies: ['technical_depth'],
              storyIds: [storyId],
            },
          ],
          asks: [{ key: 'ask:common-ask-01', text: 'What does success look like?' }],
          gaps: [
            { kind: 'question_unanswered', questionKey: 'pack:common-iq-01' },
            { kind: 'question_unanswered', questionKey: 'pack:unknown' },
            { kind: 'no_result', storyId },
          ],
          stories: { outcome: 'ok', dropped: 0 },
        },
        sources: [
          {
            id: 's1',
            kind: 'posting',
            jobId: null,
            url: 'http://insecure.example/j',
            title: 'Job',
          },
          {
            id: 's6',
            kind: 'company',
            jobId: null,
            url: 'https://globex.example',
            title: 'Globex',
          },
        ],
        factIds: [],
        briefStatus: 'ready',
        brief: {
          claims: [
            { text: 'Globex builds payments.', sourceIds: ['s1'], topic: 'product' },
            { text: 'It is a small team.', sourceIds: ['s6'], topic: 'team' },
          ],
          reason: null,
        },
        promptVersions: {},
        packVersion: 1,
      }),
    );

  it('an item without an application needs a link, and cannot be rebuilt', async () => {
    const res = await call(A, 'GET', `/v1/interviews/${unlinked}/prep-pack`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ status: 'needs_link', applicationId: null });
    const post = await call(A, 'POST', `/v1/interviews/${unlinked}/prep-pack`, { stage: 'onsite' });
    expect(post.statusCode).toBe(409);
  });

  it('a linked item reads as none until the worker saves a pack', async () => {
    const res = await call(A, 'GET', `/v1/interviews/${linked}/prep-pack`);
    expect(res.json()).toMatchObject({ status: 'none', applicationId: application, questions: [] });
  });

  it('returns the built pack with visible stories, mapped gaps and https sources only', async () => {
    await savePack();
    const res = await call(A, 'GET', `/v1/interviews/${linked}/prep-pack`);
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      status: 'ready',
      stage: 'technical',
      questions: [{ id: Q1, storyIds: [storyId] }],
      gaps: [
        { kind: 'question_unanswered', questionId: Q1 },
        { kind: 'no_result', storyId },
      ],
      stories: [
        {
          id: storyId,
          edited: false,
          factIds: [fact],
          facts: [{ id: fact, text: 'Cut p99 latency by 40%' }],
        },
      ],
      storiesOutcome: 'ok',
      brief: {
        status: 'ready',
        sources: [
          { id: 's1', url: null },
          { id: 's6', url: 'https://globex.example' },
        ],
      },
    });
    expect((body['gaps'] as unknown[]).length).toBe(2);
  });

  it("another user gets 404 on the item's pack and the user's stories", async () => {
    expect((await call(B, 'GET', `/v1/interviews/${linked}/prep-pack`)).statusCode).toBe(404);
    expect(
      (await call(B, 'POST', `/v1/interviews/${linked}/prep-pack`, { stage: 'onsite' })).statusCode,
    ).toBe(404);
    expect(
      (await call(B, 'PATCH', `/v1/stories/${storyId}`, { action: 'Mine now.' })).statusCode,
    ).toBe(404);
    expect((await call(B, 'POST', `/v1/stories/${storyId}/hide`)).statusCode).toBe(404);
  });

  it('a rebuild is queued with the stage, marks the pack building, and is limited to 3 a day', async () => {
    for (let i = 0; i < 3; i++) {
      const res = await call(A, 'POST', `/v1/interviews/${linked}/prep-pack`, { stage: 'onsite' });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ itemId: linked, status: 'building' });
    }
    expect(
      (await call(A, 'POST', `/v1/interviews/${linked}/prep-pack`, { stage: 'onsite' })).statusCode,
    ).toBe(429);
    const rows = await tdb.pool.query<{ payload: { stage: string; interviewItemId: string } }>(
      "SELECT payload FROM outbox WHERE topic = 'workflow.prep_pack' ORDER BY created_at",
    );
    // The automatic first build plus three rebuilds.
    expect(rows.rows.map((r) => r.payload.stage)).toEqual([
      'unknown',
      'onsite',
      'onsite',
      'onsite',
    ]);
    expect(
      (await call(A, 'GET', `/v1/interviews/${linked}/prep-pack`)).json<{ status: string }>()
        .status,
    ).toBe('building');
    expect(
      (await call(A, 'POST', `/v1/interviews/${linked}/prep-pack`, { stage: 'bogus' })).statusCode,
    ).toBe(400);
  });

  it("edits a story in the user's words and keeps its facts", async () => {
    expect((await call(A, 'PATCH', `/v1/stories/${storyId}`, {})).statusCode).toBe(400);
    const res = await call(A, 'PATCH', `/v1/stories/${storyId}`, {
      action: 'I profiled the hot path and added a cache.',
      result: null,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      id: storyId,
      title: 'Latency work',
      action: 'I profiled the hot path and added a cache.',
      result: null,
      edited: true,
      factIds: [expect.any(String)],
    });
  });

  it('hides a story from the pack; it is then gone for every story route', async () => {
    const res = await call(A, 'POST', `/v1/stories/${storyId}/hide`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ storyId, hidden: true });
    const pack = (await call(A, 'GET', `/v1/interviews/${linked}/prep-pack`)).json<{
      stories: unknown[];
      questions: { storyIds: string[] }[];
      gaps: { kind: string }[];
    }>();
    expect(pack.stories).toEqual([]);
    expect(pack.questions[0]?.storyIds).toEqual([]);
    expect(pack.gaps.map((g) => g.kind)).toEqual(['question_unanswered']);
    expect((await call(A, 'POST', `/v1/stories/${storyId}/hide`)).statusCode).toBe(404);
    expect((await call(A, 'PATCH', `/v1/stories/${storyId}`, { action: 'x y z' })).statusCode).toBe(
      404,
    );
  });

  it('audits each user action with ids only', async () => {
    const r = await tdb.pool.query<{ action: string; target_id: string; reason: string }>(
      "SELECT action, target_id, reason FROM audit_events WHERE user_id = $1 AND action IN ('prep_pack.requested', 'story.edited', 'story.hidden') ORDER BY created_at",
      [A],
    );
    expect(r.rows.map((x) => x.action)).toEqual([
      'prep_pack.requested',
      'prep_pack.requested',
      'prep_pack.requested',
      'story.edited',
      'story.hidden',
    ]);
    expect(new Set(r.rows.map((x) => x.reason))).toEqual(new Set(['user_request']));
  });
});
