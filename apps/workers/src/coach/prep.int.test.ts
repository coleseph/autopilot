/**
 * T-601 prep pack workflow (real Postgres + DBOS, in-process, scripted model): an interview item
 * with an application enqueues `workflow.prep_pack`, the run saves a pack with cited stories and a
 * backed brief, a re-delivered outbox row runs once, a brief failure gives `partial`, another
 * user's application is skipped, and no fact or posting text reaches a DBOS checkpoint (TM-DB-06).
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { randomUUID } from 'node:crypto';
import { insertInterviewItem, listStories, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createGateway,
  createMemoryLedger,
  type ModelTransport,
  type TransportRequest,
  type TransportResponse,
} from '@autopilot/llm-gateway';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { drainOutboxOnce } from '../workflows/dispatcher.js';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { uuidv5 } from './ids.js';
import { buildPrepPack } from './prep.js';
import { prepPackHandler, registerPrepPack } from './workflow.js';

const it = originIt(vitestIt);

const A = randomUUID();
const B = randomUUID();
const NOW = new Date('2026-12-19T12:00:00Z');
const FACT_MARKER = 'Zqredisq';
const POSTING_MARKER = 'Globex builds payment software for small businesses.';
const USAGE = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };

type Reply = (req: TransportRequest) => Omit<TransportResponse, 'usage'> & { usage?: never };

function scripted(seen: TransportRequest[], reply: Reply): ModelTransport {
  return {
    kind: 'replay',
    send(req) {
      seen.push(req);
      return Promise.resolve({ ...reply(req), usage: USAGE } as TransportResponse);
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-601 prep pack workflow', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let workflow: ReturnType<typeof registerPrepPack>;
  const seen: TransportRequest[] = [];
  let role = '';
  let redis = '';
  let kafka = '';
  let application = '';
  let otherApplication = '';
  let item = '';

  const q = <T extends Record<string, unknown>>(text: string, args: unknown[] = []) =>
    tdb.pool.query<T>(text, args);
  const one = async (text: string, args: unknown[] = []) =>
    (await q<{ id: string }>(text, args)).rows[0]?.id ?? '';

  const sentence = (text: string, factIds: string[]) => ({ text, factIds });
  const storiesOutput = () => ({
    stories: [
      {
        itemId: role,
        title: 'Cutting API latency',
        competencies: ['technical_depth', 'ownership'],
        situation: [],
        task: [],
        action: [
          sentence(`Reduced p95 API latency by 40% with a Redis cache ${FACT_MARKER}.`, [redis]),
        ],
        result: [],
      },
      {
        itemId: role,
        title: 'Billing pipeline',
        competencies: ['technical_depth'],
        situation: [],
        task: [],
        action: [sentence('Built a billing pipeline on Kafka consumers.', [kafka])],
        result: [],
      },
    ],
    declined: null,
  });
  const briefOutput = {
    claims: [
      { text: POSTING_MARKER, sourceIds: ['s1'], topic: 'product' },
      { text: 'The team uses Postgres and Kafka.', sourceIds: ['s1'], topic: 'stack' },
      { text: 'Jane Smith, our CEO, founded it in 2001.', sourceIds: ['s1'], topic: 'team' },
    ],
  };
  const ok: Reply = (req) => ({
    text: JSON.stringify(req.route === 'companyBrief' ? briefOutput : storiesOutput()),
    stopReason: 'end_turn',
    refusalCategory: null,
  });
  const gatewayWith = (reply: Reply) =>
    createGateway({
      consent: allowAllConsent(),
      transport: scripted(seen, reply),
      ledger: createMemoryLedger(),
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await q(
        'INSERT INTO users (id, workos_user_id, email, display_name) VALUES ($1, $2, $3, $4)',
        [id, `w_${n}${id.slice(0, 6)}`, `${n}@x.test`, n === 'a' ? 'Sam Rivera' : 'Bo'],
      );
    role = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1, 'Senior Software Engineer', 'Northwind Labs', '2019-03-01', true) RETURNING id",
      [A],
    );
    redis = await one(
      `INSERT INTO experience_facts (user_id, experience_item_id, text, tools, metric_value, user_verified_at)
       VALUES ($1, $2, 'Reduced p95 API latency by 40% with a Redis cache ${FACT_MARKER}', ARRAY['Redis'], 40, now()) RETURNING id`,
      [A, role],
    );
    kafka = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, user_verified_at) VALUES ($1, $2, 'Built a billing pipeline on Kafka consumers', ARRAY['Kafka'], now()) RETURNING id",
      [A, role],
    );
    const company = await one(
      "INSERT INTO companies (name, normalized_name, domain) VALUES ('Globex', 'globex', 'globex.example') RETURNING id",
    );
    const job = await one(
      `INSERT INTO jobs (title, company_id, terms_flags, content_hash, description_text, first_seen_at, last_seen_at)
       VALUES ('Backend Engineer', $1, $2::jsonb, 'h-prep', $3, $4, $4) RETURNING id`,
      [
        company,
        JSON.stringify(TEST_TERMS_FLAGS),
        `${POSTING_MARKER} The team uses Postgres and Kafka. Jane Smith founded the company.`,
        NOW,
      ],
    );
    for (const r of ['Kafka', 'Rust'])
      await q(
        "INSERT INTO job_requirements (job_id, kind, text, route, required) VALUES ($1, 'skill', $2, 'test', true)",
        [job, r],
      );
    application = await one(
      "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'one_tap', 'greenhouse', $2) RETURNING id",
      [A, job],
    );
    otherApplication = await one(
      "INSERT INTO applications (user_id, state, lane, ats, job_id) VALUES ($1, 'queued', 'one_tap', 'greenhouse', $2) RETURNING id",
      [B, job],
    );

    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    workflow = registerPrepPack({ data, gateway: gatewayWith(ok), now: () => NOW });
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  const drain = () =>
    drainOutboxOnce(data, { 'workflow.prep_pack': prepPackHandler(workflow) }, 10);
  const newItem = async (user: string, applicationId: string | null) => {
    const event = await one(
      "INSERT INTO email_events (user_id, gmail_message_id, category) VALUES ($1, $2, 'interview_scheduling') RETURNING id",
      [user, `m${randomUUID()}`],
    );
    return data.withUserTx(user, (tx) =>
      insertInterviewItem(tx, {
        trace: testTraceOrigin(),
        userId: user,
        emailEventId: event,
        applicationId,
        schedulingUrl: null,
        provider: null,
        senderVerified: false,
        replyBy: null,
      }),
    );
  };
  const waitForPack = async (applicationId: string) => {
    for (let i = 0; i < 100; i++) {
      const r = await q<{ status: string }>(
        'SELECT status FROM prep_packs WHERE application_id = $1',
        [applicationId],
      );
      if (r.rows[0] !== undefined) return r.rows[0].status;
      await new Promise((res) => setTimeout(res, 100));
    }
    return null;
  };

  it('an item without an application enqueues nothing', async () => {
    await newItem(A, null);
    const r = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM outbox WHERE topic = 'workflow.prep_pack'",
    );
    expect(r.rows[0]?.n).toBe(0);
  });

  it('an interview item with an application builds a cited pack', async () => {
    const itemId = await newItem(A, application);
    expect(itemId).not.toBeNull();
    item = itemId ?? '';
    const payload = await q<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM outbox WHERE topic = 'workflow.prep_pack'",
    );
    expect(payload.rows[0]?.payload).toEqual({
      userId: A,
      applicationId: application,
      interviewItemId: itemId,
      stage: 'unknown',
      trace: {
        traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
      },
    });
    expect(await drain()).toEqual({ delivered: 1, failed: 0 });
    expect(await waitForPack(application)).toBe('ready');

    const pack = (
      await q<{
        questions: {
          questions: { id: string; key: string; storyIds: string[] }[];
          asks: unknown[];
          gaps: { kind: string; term?: string }[];
        };
        brief_status: string;
        brief: { claims: { text: string; sourceIds: string[] }[] };
        fact_ids: string[];
        interview_item_id: string;
      }>('SELECT * FROM prep_packs WHERE application_id = $1', [application])
    ).rows[0];
    expect(pack?.interview_item_id).toBe(itemId);
    expect(pack?.questions.questions.length).toBeGreaterThanOrEqual(4);
    for (const question of pack?.questions.questions ?? [])
      expect(question.id).toBe(uuidv5(question.key));
    expect(pack?.questions.asks.length).toBeGreaterThan(0);
    expect(pack?.questions.gaps).toContainEqual(
      expect.objectContaining({ kind: 'requirement_unmet', term: 'Rust' }),
    );
    // AC 2: the person-naming claim is dropped; the rest cite a source.
    expect(pack?.brief_status).toBe('ready');
    expect(pack?.brief.claims.map((c) => c.text)).toEqual([
      POSTING_MARKER,
      'The team uses Postgres and Kafka.',
    ]);
    expect(pack?.brief.claims.every((c) => c.sourceIds.length > 0)).toBe(true);
    // AC 1: every saved story cites facts.
    const stories = await data.withUserTx(A, (tx) => listStories(tx, A));
    expect(stories).toHaveLength(2);
    expect(stories.every((s) => s.factIds.length > 0)).toBe(true);
    expect([...(pack?.fact_ids ?? [])].sort()).toEqual([redis, kafka].sort());
    const audit = await q<{ reason: string }>(
      "SELECT reason FROM audit_events WHERE action = 'prep_pack.generated' AND user_id = $1",
      [A],
    );
    expect(audit.rows.map((r) => r.reason)).toEqual(['ready']);
  });

  it('a re-delivered outbox row does not build twice', async () => {
    const calls = seen.length;
    await q(
      "UPDATE outbox SET status = 'pending', available_at = now() WHERE topic = 'workflow.prep_pack'",
    );
    expect(await drain()).toEqual({ delivered: 1, failed: 0 });
    await new Promise((res) => setTimeout(res, 500));
    expect(seen.length).toBe(calls);
    const audit = await q<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'prep_pack.generated'",
    );
    expect(audit.rows[0]?.n).toBe(1);
  });

  it('a brief failure saves a partial pack and keeps the stories', async () => {
    const refusing: Reply = (req) =>
      req.route === 'companyBrief'
        ? { text: '', stopReason: 'refusal', refusalCategory: 'other' }
        : ok(req);
    const out = await buildPrepPack(
      { data, gateway: gatewayWith(refusing), now: () => NOW },
      { userId: A, applicationId: application, interviewItemId: item, stage: 'technical' },
    );
    expect(out).toMatchObject({
      status: 'partial',
      briefStatus: 'unavailable',
      storiesOutcome: 'ok',
      stories: 2,
    });
    const r = await q<{ status: string; brief_status: string; stage: string }>(
      'SELECT status, brief_status, stage FROM prep_packs WHERE application_id = $1',
      [application],
    );
    expect(r.rows).toEqual([
      { status: 'partial', brief_status: 'unavailable', stage: 'technical' },
    ]);
  });

  it("skips another user's application", async () => {
    const out = await buildPrepPack(
      { data, gateway: gatewayWith(ok), now: () => NOW },
      {
        userId: A,
        applicationId: otherApplication,
        interviewItemId: randomUUID(),
        stage: 'unknown',
      },
    );
    expect(out).toEqual({ status: 'skipped', reason: 'not_found' });
  });

  it('keeps user data and posting text out of DBOS checkpoints (TM-DB-06)', async () => {
    const dump = await q<{ t: string }>(
      "SELECT string_agg(coalesce(output, '') || coalesce(error, ''), ' ') AS t FROM dbos.operation_outputs",
    );
    const text = dump.rows[0]?.t ?? '';
    expect(text).toContain('ready');
    expect(text).not.toContain(FACT_MARKER);
    expect(text).not.toContain(POSTING_MARKER);
    expect(text).not.toContain('Sam');
  });

  it('never sends the user name or an S2 field to a model', () => {
    for (const r of seen) {
      expect(r.user).not.toContain('Sam Rivera');
      expect(r.user).not.toContain('a@x.test');
    }
    const briefCalls = seen.filter((r) => r.route === 'companyBrief');
    expect(briefCalls.length).toBeGreaterThan(0);
    for (const r of briefCalls) expect(r.user).not.toContain(FACT_MARKER);
  });
});
