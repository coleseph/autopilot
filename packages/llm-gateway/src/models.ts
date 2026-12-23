/**
 * Models the runtime may call (ADR-0008, D-08): Claude Sonnet 5.5 and Claude Opus 5.5 only.
 * Prices are first-party API list prices per million tokens, in US dollars; the ledger stores
 * cost in micro-dollars, so a price of $2 / MTok is 2 micro-dollars per token.
 * Source: Anthropic model pricing (platform.claude.com/docs/en/about-claude/pricing), checked
 * 2026-12-19: Sonnet 5.5 $2 in / $10 out / $0.10 cache read; Opus 5.5 $4 / $20 / $0.20.
 * Cache writes (5-minute TTL) bill at 1.25x input. Re-check when a model or price changes.
 */
export const ALLOWED_MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5'] as const;
export type ModelId = (typeof ALLOWED_MODELS)[number];

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface ModelPrice {
  /** micro-dollars per uncached input token */
  readonly input: number;
  /** micro-dollars per output token (thinking included) */
  readonly output: number;
  /** micro-dollars per input token read from the prompt cache */
  readonly cacheRead: number;
  /** micro-dollars per input token written to the 5-minute prompt cache (1.25x input) */
  readonly cacheWrite: number;
}

export const PRICES: Readonly<Record<ModelId, ModelPrice>> = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
};

export function isAllowedModel(model: string): model is ModelId {
  return (ALLOWED_MODELS as readonly string[]).includes(model);
}

export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

/** Batch usage bills at half the standard price (Message Batches API, checked 2026-12-19). */
export const BATCH_PRICE_FACTOR = 0.5;

/** Cost in whole micro-dollars, rounded up so the ledger never under-reports spend. */
export function costMicros(
  model: ModelId,
  usage: TokenUsage,
  opts: { readonly batch?: boolean } = {},
): number {
  const p = PRICES[model];
  const exact =
    usage.inputTokens * p.input +
    usage.outputTokens * p.output +
    usage.cacheReadTokens * p.cacheRead +
    usage.cacheWriteTokens * p.cacheWrite;
  return Math.ceil(exact * (opts.batch === true ? BATCH_PRICE_FACTOR : 1) - 1e-9);
}

/**
 * Spend for a transport's answer: a scripted answer (system test) never reached a provider, so it
 * costs nothing whatever usage it reports, and so cannot count toward any budget or COGS.
 */
export function costOf(
  transport: 'live' | 'replay' | 'record' | 'scripted',
  model: ModelId,
  usage: TokenUsage,
  opts: { readonly batch?: boolean } = {},
): number {
  return transport === 'scripted' ? 0 : costMicros(model, usage, opts);
}

/**
 * Upper bound used for the budget check before a call: every input token at the cache-write
 * price (the most expensive input case) and the route's full max_tokens of output.
 */
export function worstCaseMicros(model: ModelId, inputTokens: number, maxTokens: number): number {
  const p = PRICES[model];
  return Math.ceil(inputTokens * Math.max(p.input, p.cacheWrite) + maxTokens * p.output);
}

/** Conservative token estimate for text before the call (about 3 characters per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3) + 16;
}
