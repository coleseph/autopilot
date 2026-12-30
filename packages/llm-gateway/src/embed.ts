/**
 * Embeddings through the gateway (T-308, D-09, ADR-0009). Voyage 4-lite turns text into 1024-d
 * vectors for pgvector. It is not a chat route, but it follows the same rules as one:
 *
 * - every input kind names its register column, so S3 and never-LLM sources are refused when
 *   the module loads (TM-LLM-02), and nothing S2 can be sent;
 * - the mode defaults to replay, where a deterministic offline embedder serves the vectors, and
 *   live calls need `LLM_ALLOW_LIVE=1` and are refused when `CI` is set;
 * - a per-user daily budget is checked against the worst case before the call and fails closed;
 * - one ledger row is written per call (tokens and cost, never text).
 *
 * The vectors come back as plain number arrays; embedding output is not model-written text, so
 * there is no prompt-injection surface and no injection eval set is needed. Posting text is
 * still untrusted data, so it is only ever embedded, never interpreted.
 */
import { createHash } from 'node:crypto';
import { currentOrigin } from '@autopilot/observability';
import { DEFAULT_LIMITS, utcDayStart, type BudgetLimits } from './budget.js';
import { requireConsent, type ConsentPort } from './consent.js';
import { LlmGatewayError } from './errors.js';
import { assertLlmSafe, type FieldSource } from './fields.js';
import type { LedgerOutcome, LedgerStore } from './ledger.js';
import { resolveMode, type GatewayMode, type ModeEnv } from './mode.js';

export const EMBEDDING_MODEL = 'voyage-4-lite' as const;
export const EMBEDDING_DIMENSIONS = 1024;
/** $0.02 per million tokens (D-09), expressed as micro-dollars per token. */
export const EMBEDDING_MICROS_PER_TOKEN = 0.02;
/** Characters kept per text (about 4k tokens, far under the context). */
export const EMBED_MAX_CHARS = 16_000;
/**
 * T-824: a provider call is filled up to the first of these: texts, and estimated tokens. Short
 * postings then share a call by the hundred, and long ones never make one that is too large.
 */
export const EMBED_BATCH_SIZE = 128;
export const EMBED_BATCH_TOKENS = 100_000;

export type EmbedInputType = 'document' | 'query';

/** What may be embedded, each tied to the register column it comes from. */
export const EMBED_KINDS = {
  jobText: { column: 'jobs.description_text' },
  factText: { column: 'experience_facts.text' },
  /** A search or profile query typed by the user; transient, never stored. */
  userQuery: { derived: 'embedding query text', cls: 'S1' },
} as const satisfies Record<string, FieldSource>;
export type EmbedKind = keyof typeof EMBED_KINDS;

for (const [kind, source] of Object.entries(EMBED_KINDS)) {
  assertLlmSafe('embed', kind, source);
}

export interface EmbeddingRequest {
  readonly texts: readonly string[];
  readonly inputType: EmbedInputType;
}
export interface EmbeddingResponse {
  readonly vectors: readonly (readonly number[])[];
  readonly totalTokens: number;
}
export interface EmbeddingTransport {
  readonly kind: 'live' | 'replay';
  embed(request: EmbeddingRequest): Promise<EmbeddingResponse>;
}

const estimateTokensOf = (chars: number): number => Math.ceil(Math.min(chars, EMBED_MAX_CHARS) / 3);

export function estimateEmbedTokens(texts: readonly string[]): number {
  return texts.reduce((sum, t) => sum + estimateTokensOf(t.length), 0);
}

/** Cuts a list into provider calls by both limits, keeping its order. `chars` is a text's length. */
export function embedBatches<T>(items: readonly T[], chars: (item: T) => number): T[][] {
  const out: T[][] = [];
  let open: T[] = [];
  let tokens = 0;
  for (const item of items) {
    const mine = estimateTokensOf(chars(item));
    if (
      open.length > 0 &&
      (open.length >= EMBED_BATCH_SIZE || tokens + mine > EMBED_BATCH_TOKENS)
    ) {
      out.push(open);
      open = [];
      tokens = 0;
    }
    open.push(item);
    tokens += mine;
  }
  if (open.length > 0) out.push(open);
  return out;
}

export function embedCostMicros(tokens: number): number {
  return Math.ceil(tokens * EMBEDDING_MICROS_PER_TOKEN - 1e-9);
}

/** Cosine similarity of two equal-length vectors. */
export function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] as number;
    const y = b[i] as number;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

/**
 * Offline embedder for replay mode and tests: hashed bag of lower-cased words and word pairs
 * into 1024 buckets, L2-normalised. Texts that share vocabulary land close together, which is
 * enough for ranking tests; it is not a stand-in for real recall quality.
 */
export function createReplayEmbeddingTransport(): EmbeddingTransport {
  const bucket = (token: string): [number, number] => {
    const h = createHash('sha256').update(token).digest();
    return [
      h.readUInt16BE(0) % EMBEDDING_DIMENSIONS,
      h[2] !== undefined && h[2] % 2 === 0 ? 1 : -1,
    ];
  };
  const one = (text: string): number[] => {
    const v = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    const words = text.toLowerCase().match(/[a-z0-9+#.]+/g) ?? [];
    const add = (tok: string, w: number) => {
      const [i, sign] = bucket(tok);
      v[i] = (v[i] as number) + sign * w;
    };
    words.forEach((w, i) => {
      add(w, 1);
      const next = words[i + 1];
      if (next !== undefined) add(`${w} ${next}`, 0.5);
    });
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
    return norm === 0 ? v : v.map((x) => x / norm);
  };
  return {
    kind: 'replay',
    embed(request) {
      const texts = request.texts;
      return Promise.resolve({
        vectors: texts.map(one),
        totalTokens: estimateEmbedTokens(texts),
      });
    },
  };
}

export interface VoyageTransportOptions {
  /** Injected from the secret manager at start-up; never read from code or the repository. */
  readonly apiKey: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
  readonly baseUrl?: string;
}

/** Live Voyage transport. Only reachable in live mode, never in CI. */
export function createVoyageTransport(options: VoyageTransportOptions): EmbeddingTransport {
  const doFetch = options.fetch ?? fetch;
  const url = `${options.baseUrl ?? 'https://api.voyageai.com'}/v1/embeddings`;
  return {
    kind: 'live',
    async embed(request) {
      let res: Response;
      try {
        res = await doFetch(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${options.apiKey}`,
          },
          body: JSON.stringify({
            model: EMBEDDING_MODEL,
            input: request.texts,
            input_type: request.inputType,
            output_dimension: EMBEDDING_DIMENSIONS,
            truncation: true,
          }),
          signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
        });
      } catch (err) {
        throw new LlmGatewayError('transport_failed', 'embedding request failed', 'embed', {
          cause: err,
        });
      }
      if (!res.ok) {
        throw new LlmGatewayError(
          'transport_failed',
          `embedding provider answered ${String(res.status)}`,
          'embed',
        );
      }
      const body = (await res.json()) as {
        data?: { embedding?: number[]; index?: number }[];
        usage?: { total_tokens?: number };
      };
      const vectors = [...(body.data ?? [])]
        .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
        .map((d) => d.embedding ?? []);
      if (
        vectors.length !== request.texts.length ||
        vectors.some((v) => v.length !== EMBEDDING_DIMENSIONS || v.some((x) => !Number.isFinite(x)))
      ) {
        throw new LlmGatewayError(
          'transport_failed',
          'embedding response had the wrong shape',
          'embed',
        );
      }
      return {
        vectors,
        totalTokens: body.usage?.total_tokens ?? estimateEmbedTokens(request.texts),
      };
    },
  };
}

/** Picks the transport for the mode. Live needs the key; replay never touches the network. */
export function selectEmbeddingTransport(
  env: ModeEnv & { readonly VOYAGE_API_KEY?: string | undefined },
): { mode: GatewayMode; transport: EmbeddingTransport } {
  const mode = resolveMode(env);
  // Scripted runs (the system test) embed offline too: the replay embedder never touches the network.
  if (mode === 'replay' || mode === 'scripted')
    return { mode, transport: createReplayEmbeddingTransport() };
  if (env.VOYAGE_API_KEY === undefined || env.VOYAGE_API_KEY === '') {
    throw new LlmGatewayError('live_not_allowed', 'live embeddings need VOYAGE_API_KEY', 'embed');
  }
  return { mode, transport: createVoyageTransport({ apiKey: env.VOYAGE_API_KEY }) };
}

export interface EmbedderDeps {
  readonly transport: EmbeddingTransport;
  /** Consent to AI data use (T-924), required. Voyage receives user text, so it is gated like a model. */
  readonly consent: ConsentPort;
  readonly ledger: LedgerStore;
  readonly limits?: BudgetLimits;
  readonly traceId?: () => string;
  readonly now?: () => Date;
}

export interface EmbedContext {
  /** The user whose text is embedded; null only for public job text. */
  readonly userId: string | null;
}

export interface EmbedResult {
  readonly vectors: readonly (readonly number[])[];
  readonly tokens: number;
  readonly costUsdMicros: number;
}

export interface Embedder {
  embed(
    kind: EmbedKind,
    ctx: EmbedContext,
    texts: readonly string[],
    inputType?: EmbedInputType,
  ): Promise<EmbedResult>;
}

export function createEmbedder(deps: EmbedderDeps): Embedder {
  const limits = deps.limits ?? DEFAULT_LIMITS;
  const traceId = deps.traceId ?? (() => currentOrigin().traceId);
  const now = deps.now ?? (() => new Date());

  const record = async (
    ctx: EmbedContext,
    outcome: LedgerOutcome,
    tokens: number,
    cost: number,
  ): Promise<void> => {
    await deps.ledger.record({
      userId: ctx.userId,
      route: 'embed',
      model: EMBEDDING_MODEL,
      effort: 'none',
      inputTokens: tokens,
      outputTokens: 0,
      costUsdMicros: cost,
      promptVersion: 'none',
      cacheHit: false,
      outcome,
      traceId: traceId(),
      transport: deps.transport.kind,
    });
  };

  const checkBudget = async (ctx: EmbedContext, worst: number): Promise<void> => {
    if (ctx.userId === null) return;
    let spent: number;
    try {
      spent = await deps.ledger.userSpendSince(ctx.userId, utcDayStart(now()));
    } catch (err) {
      await record(ctx, 'budget_unavailable', 0, 0).catch(() => undefined);
      throw new LlmGatewayError('budget_unavailable', 'could not read spend', 'embed', {
        cause: err,
      });
    }
    if (spent + worst > limits.userDailyMicros) {
      await record(ctx, 'over_budget', 0, 0).catch(() => undefined);
      throw new LlmGatewayError('over_budget', 'daily budget reached', 'embed');
    }
  };

  return {
    async embed(kind, ctx, texts, inputType = 'document') {
      if (!(kind in EMBED_KINDS)) {
        throw new LlmGatewayError('input_invalid', `unknown embed kind ${kind}`, 'embed');
      }
      if (ctx.userId === null && kind !== 'jobText') {
        throw new LlmGatewayError('input_invalid', `${kind} needs a user`, 'embed');
      }
      if (texts.some((t) => t.trim() === '')) {
        throw new LlmGatewayError('input_invalid', 'cannot embed empty text', 'embed');
      }
      // Before the budget read and the provider call (T-924). Only the public job-text kind may run
      // without a user, and it sends no user data.
      if (ctx.userId !== null) await requireConsent(deps.consent, ctx.userId, 'embed');
      const clipped = texts.map((t) => t.slice(0, EMBED_MAX_CHARS));
      const vectors: (readonly number[])[] = [];
      let tokens = 0;
      let cost = 0;
      for (const batch of embedBatches(clipped, (t) => t.length)) {
        await checkBudget(ctx, embedCostMicros(estimateEmbedTokens(batch)));
        let res: EmbeddingResponse;
        try {
          res = await deps.transport.embed({ texts: batch, inputType });
        } catch (err) {
          await record(ctx, 'transport_failed', 0, 0).catch(() => undefined);
          if (err instanceof LlmGatewayError) throw err;
          throw new LlmGatewayError('transport_failed', 'embedding failed', 'embed', {
            cause: err,
          });
        }
        const batchCost = embedCostMicros(res.totalTokens);
        await record(ctx, 'ok', res.totalTokens, batchCost);
        vectors.push(...res.vectors);
        tokens += res.totalTokens;
        cost += batchCost;
      }
      return { vectors, tokens, costUsdMicros: cost };
    },
  };
}
