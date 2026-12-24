/**
 * T-403 cover letters against a real database and a scripted model: the first letter per profile
 * needs approval (AC 1), unsupported claims are rejected (AC 2), a retry carries codes only,
 * unverified facts never reach the model, and another user's profile is never used.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { AI_CONSENT_VERSION } from '@autopilot/contracts';
import { writeAiConsent, type DataAccess } from '@autopilot/db';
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
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { approveCoverTemplateFor, composeCoverLetterForJob } from './cover.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USAGE = { inputTokens: 2_000, outputTokens: 900, cacheReadTokens: 0, cacheWriteTokens: 0 };

function scripted(replies: unknown[]): ModelTransport & { requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  return {
    kind: 'replay',
    requests,
    send(req) {
      requests.push(req);
      const body = replies[Math.min(requests.length - 1, replies.length - 1)];
      return Promise.resolve({
        text: JSON.stringify(body),
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: USAGE,
      });
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-403 composeCoverLetterForJob', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const other = randomUUID();
  let jobId = '';
  let noCompanyJob = '';
  let profile = '';
  let otherProfile = '';
  let redis = '';
  let etl = '';

  const one = async (text: string, values: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [id, n] of [
      [user, 'u'],
      [other, 'o'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
    }
    profile = await one(
      "INSERT INTO profiles (user_id, name) VALUES ($1, 'Backend') RETURNING id",
      [user],
    );
    otherProfile = await one(
      "INSERT INTO profiles (user_id, name) VALUES ($1, 'Theirs') RETURNING id",
      [other],
    );
    const current = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1, 'Senior Software Engineer', 'Northwind Labs', '2021-03-01', true) RETURNING id",
      [user],
    );
    redis = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, metric_value, user_verified_at) VALUES ($1, $2, 'Reduced p95 API latency by 40% with a Redis cache', ARRAY['Redis'], 40, now()) RETURNING id",
      [user, current],
    );
    etl = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, tools, user_verified_at) VALUES ($1, $2, 'Built a billing pipeline on Kafka consumers', ARRAY['Kafka'], now()) RETURNING id",
      [user, current],
    );
    await tdb.pool.query(
      "INSERT INTO experience_facts (user_id, experience_item_id, text) VALUES ($1, $2, 'Unverified secret claim')",
      [user, current],
    );
    const company = await one(
      "INSERT INTO companies (name, normalized_name) VALUES ('Globex', 'globex') RETURNING id",
    );
    jobId = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Backend Engineer', $1, $2::jsonb, 'h-cover') RETURNING id",
      [company, JSON.stringify(TEST_TERMS_FLAGS)],
    );
    noCompanyJob = await one(
      "INSERT INTO jobs (title, terms_flags, content_hash) VALUES ('Backend Engineer', $1::jsonb, 'h-cover2') RETURNING id",
      [JSON.stringify(TEST_TERMS_FLAGS)],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const gatewayWith = (t: ModelTransport) =>
    createGateway({ consent: allowAllConsent(), transport: t, ledger: createMemoryLedger() });
  const req = (over: Record<string, unknown> = {}) => ({
    userId: user,
    jobId,
    profileId: profile,
    signoffName: 'Sam Rivera',
    ...over,
  });
  const sentence = (text: string, kind: 'experience' | 'context', factIds: string[] = []) => ({
    text,
    kind,
    factIds,
  });
  const good = () => ({
    paragraphs: [
      {
        sentences: [
          sentence('I reduced p95 API latency by 40% with a Redis cache.', 'experience', [redis]),
          sentence('I built a billing pipeline on Kafka consumers.', 'experience', [etl]),
        ],
      },
    ],
    declined: null,
  });

  it('writes a letter from cited facts; the first one per profile needs approval (AC 1)', async () => {
    const t = scripted([good()]);
    const first = await composeCoverLetterForJob({ data, gateway: gatewayWith(t) }, req());
    expect(first.kind).toBe('ok');
    if (first.kind !== 'ok') return;
    expect(first.requiresApproval).toBe(true);
    expect([...first.factIds].sort()).toEqual([redis, etl].sort());
    expect(first.text).toMatch(/^Dear Hiring Team,\n\n/u);
    expect(first.text).toMatch(/Sincerely,\nSam Rivera$/u);
    // Unverified facts never reached the model.
    expect(JSON.stringify(t.requests)).not.toContain('Unverified secret claim');

    expect(await approveCoverTemplateFor({ data }, { userId: user, profileId: profile })).toBe(
      true,
    );
    const second = await composeCoverLetterForJob(
      { data, gateway: gatewayWith(scripted([good()])) },
      req(),
    );
    expect(second.kind === 'ok' && second.requiresApproval).toBe(false);
  });

  it('rejects unsupported claims (AC 2): the letter holds only what facts support', async () => {
    const t = scripted([
      {
        paragraphs: [
          {
            sentences: [
              sentence('I led a team of 12 engineers on Kubernetes.', 'experience', [redis]),
              sentence('I worked at Globex on payments.', 'experience', [etl]),
              sentence('I built a billing pipeline on Kafka consumers.', 'experience', [etl]),
            ],
          },
        ],
        declined: null,
      },
    ]);
    const out = await composeCoverLetterForJob({ data, gateway: gatewayWith(t) }, req());
    expect(out.kind).toBe('ok');
    if (out.kind !== 'ok') return;
    expect(out.text).toContain('Kafka');
    expect(out.text).not.toMatch(/led a team|Kubernetes|worked at Globex/u);
  });

  it('retries once with issue codes only, then needs-you when nothing is supported', async () => {
    const bad = {
      paragraphs: [
        { sentences: [sentence('I led a team of 12 engineers.', 'experience', [redis])] },
      ],
      declined: null,
    };
    const t = scripted([bad]);
    const out = await composeCoverLetterForJob({ data, gateway: gatewayWith(t) }, req());
    expect(out).toMatchObject({ kind: 'needs_you', reason: 'compose_failed' });
    expect(t.requests).toHaveLength(2);
    const second = t.requests[1]?.user ?? '';
    expect(second).toContain('unsupported_claim');
    expect(second).not.toContain('team of 12');
  });

  it('is needs-you for a missing company, another user’s profile and a declining model', async () => {
    const none = scripted([good()]);
    expect(
      await composeCoverLetterForJob(
        { data, gateway: gatewayWith(none) },
        req({ jobId: noCompanyJob }),
      ),
    ).toMatchObject({ reason: 'no_company' });
    expect(
      await composeCoverLetterForJob(
        { data, gateway: gatewayWith(none) },
        req({ profileId: otherProfile }),
      ),
    ).toMatchObject({ reason: 'profile_not_found' });
    expect(none.requests).toHaveLength(0);
    // The other user's profile cannot be approved by this user either.
    expect(await approveCoverTemplateFor({ data }, { userId: user, profileId: otherProfile })).toBe(
      false,
    );
    const declining = scripted([
      {
        paragraphs: [{ sentences: [sentence('Not enough information.', 'context')] }],
        declined: 'insufficient_facts',
      },
    ]);
    const out = await composeCoverLetterForJob({ data, gateway: gatewayWith(declining) }, req());
    expect(out).toMatchObject({ kind: 'needs_you', reason: 'compose_failed', failure: 'declined' });
    expect(declining.requests).toHaveLength(1);
  });

  it('is needs-you ai_consent_required, with no model call, without a grant at the current version (T-924)', async () => {
    const t = scripted([good()]);
    const gateway = createGateway({
      consent: createDbConsent(data, { version: AI_CONSENT_VERSION }),
      transport: t,
      ledger: createMemoryLedger(),
    });
    const out = await composeCoverLetterForJob({ data, gateway }, req());
    expect(out).toEqual({ kind: 'needs_you', reason: 'ai_consent_required' });
    expect(t.requests).toHaveLength(0);
    await data.withUserTx(user, (tx) => writeAiConsent(tx, user, 'granted', AI_CONSENT_VERSION));
    expect((await composeCoverLetterForJob({ data, gateway }, req())).kind).not.toBe('needs_you');
    expect(t.requests).toHaveLength(1);
  });
});
