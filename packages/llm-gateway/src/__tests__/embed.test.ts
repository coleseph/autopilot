import { describe, expect, it as vitestIt } from 'vitest';
import { allowAllConsent } from '../testing.js';
import {
  EMBEDDING_DIMENSIONS,
  EMBED_BATCH_SIZE,
  cosine,
  createEmbedder,
  createMemoryLedger,
  createReplayEmbeddingTransport,
  createVoyageTransport,
  selectEmbeddingTransport,
  isLlmError,
} from '../index.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const replay = createReplayEmbeddingTransport();
const make = (limits?: { userDailyMicros: number }) => {
  const ledger = createMemoryLedger();
  const embedder = createEmbedder({
    consent: allowAllConsent(),
    transport: replay,
    ledger,
    ...(limits
      ? { limits: { ...limits, routeDailyMicros: {}, defaultRouteDailyMicros: 1e9 } }
      : {}),
  });
  return { ledger, embedder };
};

describe('replay embedder', () => {
  it('is deterministic, unit length and 1024-d', async () => {
    const { embedder } = make();
    const a = await embedder.embed('jobText', { userId: null }, ['Senior TypeScript engineer']);
    const b = await embedder.embed('jobText', { userId: null }, ['Senior TypeScript engineer']);
    expect(a.vectors[0]).toEqual(b.vectors[0]);
    expect(a.vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(cosine(a.vectors[0] as number[], a.vectors[0] as number[])).toBeCloseTo(1, 6);
  });

  it('ranks texts that share vocabulary above unrelated ones', async () => {
    const { embedder } = make();
    const { vectors } = await embedder.embed('jobText', { userId: null }, [
      'backend engineer typescript postgres',
      'typescript postgres backend developer',
      'registered nurse night shift hospital',
    ]);
    const [a, b, c] = vectors as number[][];
    expect(cosine(a as number[], b as number[])).toBeGreaterThan(
      cosine(a as number[], c as number[]) + 0.3,
    );
  });
});

describe('embedder rules', () => {
  it('writes one ledger row per provider call with tokens and cost but no text', async () => {
    const { embedder, ledger } = make();
    const texts = Array.from(
      { length: EMBED_BATCH_SIZE + 1 },
      (_, i) => `posting number ${String(i)}`,
    );
    const res = await embedder.embed('jobText', { userId: null }, texts);
    expect(res.vectors).toHaveLength(texts.length);
    expect(ledger.rows).toHaveLength(2);
    expect(ledger.rows[0]).toMatchObject({ route: 'embed', model: 'voyage-4-lite', outcome: 'ok' });
    expect(JSON.stringify(ledger.rows)).not.toContain('posting number');
    expect(ledger.rows.reduce((s, r) => s + r.costUsdMicros, 0)).toBe(res.costUsdMicros);
  });

  it('refuses a user-less call for user text, and empty text', async () => {
    const { embedder } = make();
    await expect(embedder.embed('factText', { userId: null }, ['x'])).rejects.toMatchObject({
      code: 'input_invalid',
    });
    await expect(embedder.embed('jobText', { userId: null }, ['  '])).rejects.toMatchObject({
      code: 'input_invalid',
    });
  });

  it('fails closed over the per-user budget and records the refusal', async () => {
    const { embedder, ledger } = make({ userDailyMicros: 1 });
    await expect(
      embedder.embed('factText', { userId: 'u1' }, ['a'.repeat(3000)]),
    ).rejects.toSatisfy((e) => isLlmError(e, 'over_budget'));
    expect(ledger.rows.at(-1)).toMatchObject({ outcome: 'over_budget', costUsdMicros: 0 });
  });

  it('records transport failures', async () => {
    const ledger = createMemoryLedger();
    const embedder = createEmbedder({
      consent: allowAllConsent(),
      transport: { kind: 'live', embed: () => Promise.reject(new Error('boom')) },
      ledger,
    });
    await expect(embedder.embed('jobText', { userId: null }, ['x'])).rejects.toMatchObject({
      code: 'transport_failed',
    });
    expect(ledger.rows[0]?.outcome).toBe('transport_failed');
  });
});

describe('modes', () => {
  it('defaults to replay and refuses live in CI or without the opt-in', () => {
    expect(selectEmbeddingTransport({}).mode).toBe('replay');
    expect(() => selectEmbeddingTransport({ LLM_MODE: 'live', CI: 'true' })).toThrow();
    expect(() => selectEmbeddingTransport({ LLM_MODE: 'live' })).toThrow();
    expect(() => selectEmbeddingTransport({ LLM_MODE: 'live', LLM_ALLOW_LIVE: '1' })).toThrow(
      /VOYAGE_API_KEY/,
    );
  });

  it('live transport sends the model and checks the response shape', async () => {
    let sent: Record<string, unknown> = {};
    const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1);
    const t = createVoyageTransport({
      apiKey: 'k',
      fetch: ((_u: string, init: RequestInit) => {
        sent = JSON.parse(init.body as string) as Record<string, unknown>;
        return Promise.resolve(
          new Response(
            JSON.stringify({ data: [{ index: 0, embedding: vec }], usage: { total_tokens: 7 } }),
          ),
        );
      }) as unknown as typeof fetch,
    });
    const res = await t.embed({ texts: ['a'], inputType: 'query' });
    expect(sent).toMatchObject({
      model: 'voyage-4-lite',
      input_type: 'query',
      output_dimension: 1024,
    });
    expect(res.totalTokens).toBe(7);
    const bad = createVoyageTransport({
      apiKey: 'k',
      fetch: () => Promise.resolve(new Response(JSON.stringify({ data: [] }))),
    });
    await expect(bad.embed({ texts: ['a'], inputType: 'document' })).rejects.toMatchObject({
      code: 'transport_failed',
    });
  });
});
