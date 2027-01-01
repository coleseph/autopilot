/**
 * T-401 tailoring step against a real database and a scripted model: headers come from stored
 * roles, a fabricated bullet and a posting-only skill are removed, unverified facts never reach
 * the model, and every failure is needs_you rather than an unvalidated document.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { AI_CONSENT_VERSION } from '@autopilot/contracts';
import { readAiConsent, writeAiConsent, withdrawAiConsent, type DataAccess } from '@autopilot/db';
import {
  TEST_TERMS_FLAGS,
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createDbConsent,
  createGateway,
  createMemoryLedger,
  type BudgetLimits,
  type ModelTransport,
  type TransportRequest,
  type TransportResponse,
} from '@autopilot/llm-gateway';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { tailorResumeForJob } from './tailor.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USAGE = { inputTokens: 2_000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0 };

function scripted(
  reply: () => TransportResponse,
): ModelTransport & { requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  return {
    kind: 'replay',
    requests,
    send(req) {
      requests.push(req);
      return Promise.resolve(reply());
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-401 tailorResumeForJob', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const empty = randomUUID();
  let jobId = '';
  let current = '';
  let past = '';
  let redis = '';
  let etl = '';

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [id, n] of [
      [user, 'u'],
      [empty, 'e'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
    }
    current = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1, 'Senior Software Engineer', 'Northwind Labs', '2021-03-01', true) RETURNING id",
      [user],
    );
    past = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, end_date) VALUES ($1, 'Software Engineer', 'Contoso Analytics', '2018-06-01', '2021-02-01') RETURNING id",
      [user],
    );
    redis = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, metric_value, user_verified_at) VALUES ($1, $2, 'Reduced p95 API latency by 40% with a Redis cache', ARRAY['Redis'], 40, now()) RETURNING id",
      [user, current],
    );
    etl = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, user_verified_at) VALUES ($1, $2, 'Built a TypeScript ETL pipeline into Postgres', ARRAY['TypeScript','Postgres'], now()) RETURNING id",
      [user, past],
    );
    await tdb.pool.query(
      "INSERT INTO experience_facts (user_id, experience_item_id, text) VALUES ($1, $2, 'Unverified secret claim')",
      [user, current],
    );
    await tdb.pool.query("INSERT INTO skills (user_id, name) VALUES ($1, 'TypeScript')", [user]);
    jobId = await one(
      "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Backend Engineer', $1::jsonb, 'h-tailor') RETURNING id",
      [JSON.stringify(TEST_TERMS_FLAGS)],
    );
    await tdb.pool.query(
      `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
       VALUES ('h-tailor', 1, $1::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
      [
        JSON.stringify([
          { text: 'Redis', kind: 'skill', required: true, years: null },
          { text: 'Kubernetes', kind: 'skill', required: true, years: null },
        ]),
      ],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const gatewayWith = (t: ModelTransport) =>
    createGateway({ consent: allowAllConsent(), transport: t, ledger: createMemoryLedger() });

  it('assembles a validated resume and removes what the facts do not support', async () => {
    const t = scripted(() => ({
      text: JSON.stringify({
        summary: { text: 'Engineer who cut API latency 40% with Redis', factIds: [redis] },
        sections: [
          {
            roleId: current,
            bullets: [
              { text: 'Cut p95 API latency 40% with a Redis cache', factIds: [redis] },
              { text: 'Led 12 engineers running Kubernetes', factIds: [redis] },
            ],
          },
          {
            roleId: past,
            bullets: [{ text: 'Built a TypeScript ETL pipeline into Postgres', factIds: [etl] }],
          },
        ],
        skills: ['TypeScript', 'Kubernetes'],
      }),
      stopReason: 'end_turn',
      refusalCategory: null,
      usage: USAGE,
    }));
    const out = await tailorResumeForJob(
      { data, gateway: gatewayWith(t) },
      { userId: user, jobId },
    );
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(out.report.ok).toBe(true);
    expect(out.dropped).toBe(2);
    expect(out.doc.sections.map((s) => s.header.title)).toEqual([
      'Senior Software Engineer',
      'Software Engineer',
    ]);
    expect(out.doc.sections[0]?.bullets.map((b) => b.text)).toEqual([
      'Cut p95 API latency 40% with a Redis cache',
    ]);
    expect(out.doc.skills).toEqual(['TypeScript']);
    expect(new Set(out.factIds)).toEqual(new Set([redis, etl]));
    expect(out.costUsdMicros).toBeGreaterThan(0);

    const sent = t.requests[0]?.user ?? '';
    expect(sent).not.toContain('Unverified secret claim');
    expect(sent).toMatch(/<untrusted id="[a-f0-9]{16}" field="facts">/);
    expect(sent).toMatch(/<untrusted id="[a-f0-9]{16}" field="posting">/);
  });

  it('is needs_you when the model refuses', async () => {
    const t = scripted(() => ({
      text: '',
      stopReason: 'refusal',
      refusalCategory: 'other',
      usage: USAGE,
    }));
    const out = await tailorResumeForJob(
      { data, gateway: gatewayWith(t) },
      { userId: user, jobId },
    );
    expect(out).toEqual({ kind: 'needs_you', reason: 'model_refused' });
  });

  it("says the person's own spent allowance only when the limit was theirs (T-980 D8)", async () => {
    const t = scripted(() => {
      throw new Error('must not be called');
    });
    const gatewayLimited = (limits: BudgetLimits) =>
      createGateway({
        consent: allowAllConsent(),
        transport: t,
        ledger: createMemoryLedger(),
        limits,
      });
    const base = { userDailyMicros: 1e12, routeDailyMicros: {}, defaultRouteDailyMicros: 1e12 };
    const mine = await tailorResumeForJob(
      { data, gateway: gatewayLimited({ ...base, userDailyMicros: 1 }) },
      { userId: user, jobId },
    );
    expect(mine).toEqual({ kind: 'needs_you', reason: 'over_budget' });
    const ours = await tailorResumeForJob(
      { data, gateway: gatewayLimited({ ...base, defaultRouteDailyMicros: 1 }) },
      { userId: user, jobId },
    );
    expect(ours).toEqual({ kind: 'needs_you', reason: 'model_failed' });
  });

  it('is needs_you without a model call when the user has no citable facts', async () => {
    const t = scripted(() => {
      throw new Error('must not be called');
    });
    const out = await tailorResumeForJob(
      { data, gateway: gatewayWith(t) },
      { userId: empty, jobId },
    );
    expect(out).toEqual({ kind: 'needs_you', reason: 'no_citable_facts' });
    expect(t.requests).toHaveLength(0);
  });

  it('is needs_you for an unknown job', async () => {
    const t = scripted(() => {
      throw new Error('must not be called');
    });
    const out = await tailorResumeForJob(
      { data, gateway: gatewayWith(t) },
      { userId: user, jobId: randomUUID() },
    );
    expect(out).toEqual({ kind: 'needs_you', reason: 'job_not_found' });
  });

  describe('T-924 consent, on the real worker login and the real database port', () => {
    const real = (t: ModelTransport) =>
      createGateway({
        consent: createDbConsent(data, { version: AI_CONSENT_VERSION }),
        transport: t,
        ledger: createMemoryLedger(),
      });
    const reply = () => {
      throw new Error('the model must not be called without consent');
    };

    it('is needs_you ai_consent_required with no model call until the user grants, then runs, then stops after withdrawal (AC 2)', async () => {
      const t = scripted(reply);
      const before = await tailorResumeForJob({ data, gateway: real(t) }, { userId: user, jobId });
      expect(before).toEqual({ kind: 'needs_you', reason: 'ai_consent_required' });
      expect(t.requests).toHaveLength(0);

      await data.withUserTx(user, (tx) => writeAiConsent(tx, user, 'declined', AI_CONSENT_VERSION));
      const declined = await tailorResumeForJob(
        { data, gateway: real(t) },
        { userId: user, jobId },
      );
      expect(declined).toEqual({ kind: 'needs_you', reason: 'ai_consent_required' });
      expect(t.requests).toHaveLength(0);

      await data.withUserTx(user, (tx) => writeAiConsent(tx, user, 'granted', AI_CONSENT_VERSION));
      const granted = scripted(() => ({
        text: JSON.stringify({
          summary: { text: 'Engineer who cut API latency 40% with Redis', factIds: [redis] },
          sections: [
            {
              roleId: current,
              bullets: [
                { text: 'Reduced p95 API latency by 40% with a Redis cache', factIds: [redis] },
              ],
            },
          ],
          skills: ['TypeScript'],
        }),
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: USAGE,
      }));
      const ok = await tailorResumeForJob(
        { data, gateway: real(granted) },
        { userId: user, jobId },
      );
      expect(ok.kind).toBe('ok');
      expect(granted.requests).toHaveLength(1);

      await data.withUserTx(user, (tx) => withdrawAiConsent(tx, user, AI_CONSENT_VERSION));
      const after = await tailorResumeForJob(
        { data, gateway: real(granted) },
        { userId: user, jobId },
      );
      expect(after).toEqual({ kind: 'needs_you', reason: 'ai_consent_required' });
      expect(granted.requests).toHaveLength(1);
    });

    it('reads the answer inside the caller’s open transaction without a second connection', async () => {
      await data.withUserTx(user, (tx) => writeAiConsent(tx, user, 'granted', AI_CONSENT_VERSION));
      const port = createDbConsent(data, { version: AI_CONSENT_VERSION });
      // data is a one-connection-at-a-time worker login in this test (max 4); hold all four user
      // transactions open at once and still read: a second connection per call would deadlock.
      const reads = await Promise.all(
        Array.from({ length: 4 }, () => data.withUserTx(user, async () => port.isGranted(user))),
      );
      expect(reads).toEqual([true, true, true, true]);
      expect((await data.withUserTx(user, (tx) => readAiConsent(tx, user))).answer).toBe('granted');
    });
  });
});
