/**
 * T-602 practice scoring (text mode) against a real database and a scripted model: the flow from
 * a stored answer to a scored session (AC 3), the per-user score cache that spares the model on a
 * byte-identical answer (AC 2), no cache across users, the too_long guard, and a model failure
 * leaving the code dimensions standing as `score_unavailable`.
 */
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { type DataAccess } from '@autopilot/db';
import {
  acceptPracticeAnswer,
  createPracticeSession,
  getPracticeSession,
  getScheduleBox,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import {
  createGateway,
  createMemoryLedger,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { scorePracticeSession } from './score.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const USAGE = { inputTokens: 900, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0 };
const Q = 'pack:abc-123';
const ANSWER =
  'Our checkout API timed out under load last spring. I owned the fix. I added a Redis cache and cut p95 latency by 40 percent, which removed the weekly pages.';

const part = (present: boolean, quote: string) => ({ present, quote });
const judgement = () => ({
  star: {
    situation: part(true, 'checkout API timed out under load'),
    task: part(true, 'I owned the fix'),
    action: part(true, 'I added a Redis cache'),
    result: part(true, 'cut p95 latency by 40 percent'),
  },
  specificity: 'specific',
  specificityQuotes: ['p95 latency by 40 percent'],
  measurableResult: part(true, 'cut p95 latency by 40 percent'),
  relevance: 'on_topic',
});

function scripted(
  replies: (() => unknown)[],
  fail = false,
): ModelTransport & { requests: TransportRequest[] } {
  const requests: TransportRequest[] = [];
  return {
    kind: 'replay',
    requests,
    send(req) {
      requests.push(req);
      if (fail) return Promise.reject(new Error('provider down'));
      const body = replies[Math.min(requests.length - 1, replies.length - 1)]?.();
      return Promise.resolve({
        text: JSON.stringify(body),
        stopReason: 'end_turn',
        refusalCategory: null,
        usage: USAGE,
      });
    },
  };
}

describe.skipIf(DATABASE_URL === undefined)('T-602 scorePracticeSession', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `wos_${n}`,
        `${n}@example.test`,
      ]);
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const gatewayWith = (t: ModelTransport) =>
    createGateway({ consent: allowAllConsent(), transport: t, ledger: createMemoryLedger() });

  const answered = (user: string, text: string) =>
    data.withUserTx(user, async (tx) => {
      const id = await createPracticeSession(tx, user, {
        questionKey: Q,
        questionText: 'Tell me about a time you improved performance.',
        mode: 'text',
      });
      await acceptPracticeAnswer(tx, id, { kind: 'text', text });
      return id;
    });

  const view = (user: string, id: string) =>
    data.withUserTx(user, (tx) => getPracticeSession(tx, id));

  it('scores a text answer end to end and schedules the question (AC 3)', async () => {
    const t = scripted([judgement]);
    const id = await answered(a, ANSWER);
    const out = await scorePracticeSession(
      { data, gateway: gatewayWith(t) },
      { userId: a, sessionId: id },
    );
    expect(out).toMatchObject({ kind: 'done', modelScored: true, cached: false });
    const s = await view(a, id);
    expect(s?.status).toBe('done');
    expect(s?.failure).toBeNull();
    expect(t.requests).toHaveLength(1);
    expect(await data.withUserTx(a, (tx) => getScheduleBox(tx, Q))).not.toBeNull();
  });

  it('serves a byte-identical answer from this user’s cache without a model call (AC 2)', async () => {
    const t = scripted([judgement]);
    const id = await answered(a, ANSWER);
    const out = await scorePracticeSession(
      { data, gateway: gatewayWith(t) },
      { userId: a, sessionId: id },
    );
    expect(out).toMatchObject({ kind: 'done', cached: true });
    expect(t.requests).toHaveLength(0);
  });

  it('never matches another user’s cache', async () => {
    const t = scripted([judgement]);
    const id = await answered(b, ANSWER);
    const out = await scorePracticeSession(
      { data, gateway: gatewayWith(t) },
      { userId: b, sessionId: id },
    );
    expect(out).toMatchObject({ kind: 'done', cached: false });
    expect(t.requests).toHaveLength(1);
  });

  it('retries once on invalid model output', async () => {
    const t = scripted([() => ({ nonsense: true }), judgement]);
    const id = await answered(a, `${ANSWER} Extra sentence so the key differs.`);
    const out = await scorePracticeSession(
      { data, gateway: gatewayWith(t) },
      { userId: a, sessionId: id },
    );
    expect(out).toMatchObject({ kind: 'done', modelScored: true });
    expect(t.requests).toHaveLength(2);
  });

  it('keeps the code scores and says score_unavailable when the model fails', async () => {
    const t = scripted([judgement], true);
    const id = await answered(a, `${ANSWER} Another distinct tail for this one.`);
    const out = await scorePracticeSession(
      { data, gateway: gatewayWith(t) },
      { userId: a, sessionId: id },
    );
    expect(out).toMatchObject({ kind: 'done', modelScored: false });
    const s = await view(a, id);
    expect(s?.status).toBe('done');
    expect(s?.failure).toBe('score_unavailable');
  });

  it('fails an over-long transcript as too_long without calling the model', async () => {
    const t = scripted([judgement]);
    const id = await answered(a, 'word '.repeat(1_000));
    const out = await scorePracticeSession(
      { data, gateway: gatewayWith(t) },
      { userId: a, sessionId: id },
    );
    expect(out).toEqual({ kind: 'failed', failure: 'too_long' });
    expect(t.requests).toHaveLength(0);
    expect((await view(a, id))?.failure).toBe('too_long');
  });

  it('skips sessions that are not awaiting scoring', async () => {
    const id = await data.withUserTx(a, (tx) =>
      createPracticeSession(tx, a, { questionKey: Q, questionText: 'Q?', mode: 'text' }),
    );
    const out = await scorePracticeSession(
      { data, gateway: gatewayWith(scripted([judgement])) },
      { userId: a, sessionId: id },
    );
    expect(out).toEqual({ kind: 'skipped', reason: 'not_scoring' });
  });
});
