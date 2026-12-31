/**
 * Embedding passes (T-308). Jobs: prune closed jobs' vectors, list open jobs whose vector is
 * missing or built from older text, embed them through the gateway, then write the vectors, one
 * provider call and one transaction at a time. Facts: the same for one user's unembedded facts. The model call never happens inside
 * a database transaction, and a failed pass leaves everything it did not finish still listed, so the
 * next pass picks it up.
 */
import { mayLeaveForModel } from '@autopilot/core';
import {
  claimJobsToEmbed,
  listFactsToEmbed,
  listJobsToEmbed,
  pruneClosedJobEmbeddings,
  releaseEmbedClaims,
  setFactEmbedding,
  upsertJobEmbeddings,
  type DataAccess,
  type FactToEmbed,
  type Tx,
} from '@autopilot/db';
import { drain, halves } from '../processing/drain.js';
import { EMBEDDING_MODEL, embedBatches, isLlmError, type Embedder } from '@autopilot/llm-gateway';

import { currentOrigin } from '@autopilot/observability';
export interface EmbedDeps {
  readonly data: DataAccess;
  readonly embedder: Embedder;
}

export interface EmbedSummary {
  readonly embedded: number;
  /** Closed jobs whose vectors were deleted (job passes only). */
  readonly pruned: number;
  readonly costUsdMicros: number;
  /** The per-user daily budget stopped the pass. */
  readonly budgetExhausted: boolean;
  /** A fact changed while it was being embedded; its vector was dropped. */
  readonly skippedStale: number;
}

const DEFAULT_LIMIT = 256;

/** What the job vector is built from: the title leads, then the posting text. */
export function jobEmbeddingText(title: string, description: string): string {
  return `${title.trim()}\n\n${description.trim()}`;
}

/** What a fact vector is built from: the sentence plus the tools it names. */
export function factEmbeddingText(text: string, tools: readonly string[]): string {
  return tools.length === 0 ? text.trim() : `${text.trim()}\nTools: ${tools.join(', ')}`;
}

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

const isBudget = (err: unknown): boolean =>
  isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable');

export interface EmbedJobsOptions {
  /** Jobs listed at most in this run; default: until none waits. */
  readonly limit?: number;
  readonly width?: number;
  readonly budgetMs?: number;
  readonly signal?: AbortSignal;
}

const WINDOW = 5_000;
/**
 * Provider calls under way at once. 300,000 postings in two hours is 42 a second; four calls of up
 * to 128 postings reach that even when each takes ten seconds.
 */
const DEFAULT_WIDTH = 4;
/** Halving a full call down to one posting takes seven failures; more means the provider is down. */
const MAX_PROVIDER_FAILURES = 9;

/** One provider call for jobs this worker leased. The lease ends with it, however it goes. */
async function embedClaimed(
  { data, embedder }: EmbedDeps,
  jobs: Awaited<ReturnType<typeof claimJobsToEmbed>>,
): Promise<number> {
  const ids = jobs.map((j) => j.id);
  try {
    const result = await embedder.embed(
      'jobText',
      { userId: null },
      jobs.map((j) => jobEmbeddingText(j.title, j.descriptionText)),
      'document',
    );
    const rows = jobs.map((j, i) => ({
      jobId: j.id,
      model: EMBEDDING_MODEL,
      vector: result.vectors[i] as readonly number[],
      contentHash: j.contentHash,
    }));
    await sys(data, 'store job embeddings', async (tx) => {
      await upsertJobEmbeddings(tx, rows);
      await releaseEmbedClaims(tx, ids);
    });
    return result.costUsdMicros;
  } catch (err) {
    await sys(data, 'release jobs not embedded', (tx) => releaseEmbedClaims(tx, ids));
    throw err;
  }
}

/**
 * T-824: embeds until no open job lacks a current vector. A unit is one provider call, filled by
 * size. Its jobs are leased first, so two workers never pay for the same posting.
 */
export async function runEmbedJobsPass(
  deps: EmbedDeps,
  options: EmbedJobsOptions = {},
): Promise<EmbedSummary> {
  const { data } = deps;
  const pruned = await sys(data, 'prune closed jobs', (tx) => pruneClosedJobEmbeddings(tx));
  const aside = new Set<string>();
  let left = options.limit ?? Number.POSITIVE_INFINITY;
  let costUsdMicros = 0;
  let budgetExhausted = false;

  const embedUnit = async (ids: readonly string[]): Promise<number> => {
    const jobs = await sys(data, 'claim jobs to embed', (tx) =>
      claimJobsToEmbed(tx, EMBEDDING_MODEL, ids),
    );
    if (jobs.length === 0) return 0;
    try {
      const cost = await embedClaimed(deps, jobs);
      costUsdMicros += cost;
      return jobs.length;
    } catch (err) {
      if (!isBudget(err)) throw err;
      budgetExhausted = true;
      return 0;
    }
  };

  const s = await drain<readonly string[]>({
    list: async () => {
      if (left <= 0 || budgetExhausted) return [];
      const due = (
        await sys(data, 'list jobs to embed', (tx) =>
          listJobsToEmbed(tx, EMBEDDING_MODEL, Math.min(WINDOW, left) + aside.size),
        )
      ).filter((d) => !aside.has(d.id));
      left -= due.length;
      return embedBatches(due, (d) => d.chars).map((unit) => unit.map((d) => d.id));
    },
    process: embedUnit,
    split: halves,
    setAside: (ids) => {
      for (const id of ids) aside.add(id);
      return Promise.resolve();
    },
    width: options.width ?? DEFAULT_WIDTH,
    budgetMs: options.budgetMs ?? 5 * 60_000,
    maxFailures: MAX_PROVIDER_FAILURES,
    signal: options.signal,
  });
  // Nothing went through: the provider is down, and the run must say so.
  if (s.done === 0 && s.lastError !== undefined) throw s.lastError as Error;
  return { embedded: s.done, pruned, costUsdMicros, budgetExhausted, skippedStale: 0 };
}

const MAX_REFUSED_PAGES = 5;

/**
 * T-741 D11: a fact is embedded only when the screen says clean or the person's mark fits its text
 * (rows from before the gate have no mark). A refused fact stays without a vector and is skipped
 * for the rest of the run, so refused facts never fill the page.
 */
async function listFactsThatMayLeave(
  data: DataAccess,
  userId: string,
  limit: number,
): Promise<FactToEmbed[]> {
  const skip: string[] = [];
  for (let page = 0; page < MAX_REFUSED_PAGES; page += 1) {
    const listed = await data.withUserTx(userId, (tx) => listFactsToEmbed(tx, limit, skip));
    const allowed = listed.filter((f) => mayLeaveForModel([f.text], f.aboutWorkHash));
    if (allowed.length > 0 || listed.length === 0) return allowed;
    skip.push(...listed.map((f) => f.id));
  }
  return [];
}

/** Embeds one user's facts that have no vector yet. Runs for the user, inside their RLS scope. */
export async function runEmbedFactsPass(
  deps: EmbedDeps,
  userId: string,
  options: { readonly limit?: number } = {},
): Promise<EmbedSummary> {
  const { data, embedder } = deps;
  const facts = await listFactsThatMayLeave(data, userId, options.limit ?? DEFAULT_LIMIT);
  if (facts.length === 0) {
    return { embedded: 0, pruned: 0, costUsdMicros: 0, budgetExhausted: false, skippedStale: 0 };
  }
  let result;
  try {
    result = await embedder.embed(
      'factText',
      { userId },
      facts.map((f) => factEmbeddingText(f.text, f.tools)),
      'document',
    );
  } catch (err) {
    if (isBudget(err)) {
      return { embedded: 0, pruned: 0, costUsdMicros: 0, budgetExhausted: true, skippedStale: 0 };
    }
    throw err;
  }
  let skippedStale = 0;
  await data.withUserTx(userId, async (tx) => {
    for (const [i, fact] of facts.entries()) {
      const stored = await setFactEmbedding(
        tx,
        fact.id,
        result.vectors[i] as readonly number[],
        fact.textHash,
      );
      if (!stored) skippedStale += 1;
    }
  });
  return {
    embedded: facts.length - skippedStale,
    pruned: 0,
    costUsdMicros: result.costUsdMicros,
    budgetExhausted: false,
    skippedStale,
  };
}
