/**
 * T-846 intro request run (real Postgres, scripted model): a queued request becomes a saved version,
 * the words are gone from the row afterwards, a refusal is saved as a fixed code, and another
 * person's request is skipped.
 */
import { originIt } from '@autopilot/observability/testing';
import { allowAllConsent } from '@autopilot/llm-gateway/testing';
import { randomUUID } from 'node:crypto';
import { createIntroRequest, listIntroVersions, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { createGateway, createMemoryLedger, type TransportResponse } from '@autopilot/llm-gateway';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { buildIntroRequest, closeFailedIntroRequest } from './intro.js';

const it = originIt(vitestIt);
const A = randomUUID();
const B = randomUUID();
const USAGE = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 };
const TEN = 'I built the payments retry queue and kept it running well';

describe.skipIf(DATABASE_URL === undefined)('T-846 intro request', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let fact = '';
  const seen: string[] = [];
  const gatewayOf = (pieces: unknown[], declined: string | null = null) =>
    createGateway({
      consent: allowAllConsent(),
      transport: {
        kind: 'replay',
        send(req) {
          seen.push(req.user);
          return Promise.resolve({
            text: JSON.stringify({ pieces, declined }),
            stopReason: 'end_turn',
            refusalCategory: null,
            usage: USAGE,
          } as TransportResponse);
        },
      },
      ledger: createMemoryLedger(),
    });
  const listIntroRequestsFor = async (id: string) =>
    (
      await tdb.pool.query<{ status: string }>('SELECT status FROM intro_requests WHERE id = $1', [
        id,
      ])
    ).rows[0] ?? { status: '' };
  const ask = (kind: 'intro_30' | 'gap', words: string[]) =>
    data.withUserTx(A, (tx) =>
      createIntroRequest(tx, A, { kind, profileKey: 'default', jobId: null, ownWords: words }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const)
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}${id.slice(0, 6)}`,
        `${n}@x.test`,
      ]);
    const role = (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO experience_items (user_id, title, employer, is_current) VALUES ($1, 'Senior Engineer', 'Northwind Labs', true) RETURNING id",
        [A],
      )
    ).rows[0]?.id;
    fact =
      (
        await tdb.pool.query<{ id: string }>(
          "INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1, $2, 'Built the payments retry queue', now()) RETURNING id",
          [A, role],
        )
      ).rows[0]?.id ?? '';
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  const pieces = (n: number) =>
    Array.from({ length: n }, () => ({ text: TEN, factIds: [fact], own: false }));

  it('saves a checked answer, clears the words, and skips it the second time', async () => {
    const r = await ask('intro_30', []);
    const gw = gatewayOf(pieces(7));
    expect(
      await buildIntroRequest({ data, gateway: gw }, { userId: A, requestId: r?.id ?? '' }),
    ).toBe('ready');
    const versions = await data.withUserTx(A, (tx) => listIntroVersions(tx, A));
    expect(versions).toHaveLength(1);
    expect(versions[0]?.factIds).toEqual([fact]);
    expect(
      await buildIntroRequest({ data, gateway: gw }, { userId: A, requestId: r?.id ?? '' }),
    ).toBe('skipped');
  });

  it('two runs for one request save one version only (a redelivered or doubled row)', async () => {
    const before = (await data.withUserTx(A, (tx) => listIntroVersions(tx, A))).length;
    const r = await ask('intro_30', []);
    const deps = { data, gateway: gatewayOf(pieces(7)) };
    const outs = await Promise.all([
      buildIntroRequest(deps, { userId: A, requestId: r?.id ?? '' }),
      buildIntroRequest(deps, { userId: A, requestId: r?.id ?? '' }),
    ]);
    expect([...outs].sort()).toEqual(['ready', 'skipped']);
    const after = (await data.withUserTx(A, (tx) => listIntroVersions(tx, A))).length;
    expect(after - before).toBe(1);
  });

  it('refuses a reason kind with no words without calling the model', async () => {
    seen.length = 0;
    const r = await ask('gap', []);
    const out = await buildIntroRequest(
      { data, gateway: gatewayOf(pieces(7)) },
      { userId: A, requestId: r?.id ?? '' },
    );
    expect(out).toBe('needs_own_words');
    expect(seen).toHaveLength(0);
    const row = await tdb.pool.query<{ status: string; refusal: string; own_words: string[] }>(
      'SELECT status, refusal, own_words FROM intro_requests WHERE id = $1',
      [r?.id],
    );
    expect(row.rows[0]).toMatchObject({ status: 'refused', refusal: 'needs_own_words' });
  });

  it('never sends words that the screen would cut, and empties them', async () => {
    seen.length = 0;
    const r = await ask('gap', ['I was out of work because of my depression.']);
    const out = await buildIntroRequest(
      { data, gateway: gatewayOf(pieces(7)) },
      { userId: A, requestId: r?.id ?? '' },
    );
    expect(out).toBe('words_not_clean');
    expect(seen).toHaveLength(0);
    const row = await tdb.pool.query<{ own_words: string[] }>(
      'SELECT own_words FROM intro_requests WHERE id = $1',
      [r?.id],
    );
    expect(row.rows[0]?.own_words).toEqual([]);
  });

  it('skips a request that belongs to someone else', async () => {
    const r = await ask('intro_30', []);
    expect(
      await buildIntroRequest(
        { data, gateway: gatewayOf(pieces(7)) },
        { userId: B, requestId: r?.id ?? '' },
      ),
    ).toBe('skipped');
  });

  it('closes a request the workflow gave up on as failed, clears the words, and does nothing twice (W3)', async () => {
    const r = await ask('gap', ['I took a year out to care for family.']);
    const req = { userId: A, requestId: r?.id ?? '' };
    expect(await closeFailedIntroRequest({ data, gateway: gatewayOf([]) }, req)).toBe('failed');
    const row = await tdb.pool.query<{
      status: string;
      own_words: string[];
      refusal: string | null;
    }>('SELECT status, own_words, refusal FROM intro_requests WHERE id = $1', [r?.id]);
    expect(row.rows[0]).toEqual({ status: 'failed', own_words: [], refusal: null });
    // A later run of the same request finds it closed, and a second close changes nothing.
    expect(await buildIntroRequest({ data, gateway: gatewayOf([]) }, req)).toBe('skipped');
    await closeFailedIntroRequest({ data, gateway: gatewayOf([]) }, req);
    expect((await listIntroRequestsFor(r?.id ?? '')).status).toBe('failed');
  });
});
