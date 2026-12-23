/**
 * Embedding passes (T-308). Jobs: prune closed jobs' vectors, list open jobs whose vector is
 * missing or built from older text, embed them through the gateway, then write the vectors in one
 * transaction. Facts: the same for one user's unembedded facts. The model call never happens inside
 * a database transaction, and a failed pass leaves everything it did not finish still listed, so the
 * next pass picks it up.
 */
import {
  listFactsToEmbed,
  listJobsToEmbed,
  pruneClosedJobEmbeddings,
  setFactEmbedding,
  upsertJobEmbeddings,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { EMBEDDING_MODEL, isLlmError, type Embedder } from '@autopilot/llm-gateway';
import { currentTraceId } from '@autopilot/observability';
import { randomUUID } from 'node:crypto';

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
  return data.withSystemTx(
    { scope: 'discovery', reason, traceId: currentTraceId() ?? randomUUID() },
    fn,
  );
}

const isBudget = (err: unknown): boolean =>
  isLlmError(err, 'over_budget') || isLlmError(err, 'budget_unavailable');

export async function runEmbedJobsPass(
  deps: EmbedDeps,
  options: { readonly limit?: number; readonly signal?: AbortSignal } = {},
): Promise<EmbedSummary> {
  const { data, embedder } = deps;
  const { pruned, jobs } = await sys(data, 'list jobs to embed', async (tx) => ({
    pruned: await pruneClosedJobEmbeddings(tx),
    jobs: await listJobsToEmbed(tx, EMBEDDING_MODEL, options.limit ?? DEFAULT_LIMIT),
  }));
  // Also stop before the model call once the scheduler's timeout fired; the jobs stay listed.
  if (jobs.length === 0 || options.signal?.aborted === true) {
    return { embedded: 0, pruned, costUsdMicros: 0, budgetExhausted: false, skippedStale: 0 };
  }
  const texts = jobs.map((j) => jobEmbeddingText(j.title, j.descriptionText));
  let result;
  try {
    result = await embedder.embed('jobText', { userId: null }, texts, 'document');
  } catch (err) {
    if (isBudget(err)) {
      return { embedded: 0, pruned, costUsdMicros: 0, budgetExhausted: true, skippedStale: 0 };
    }
    throw err;
  }
  await sys(data, 'store job embeddings', (tx) =>
    upsertJobEmbeddings(
      tx,
      jobs.map((j, i) => ({
        jobId: j.id,
        model: EMBEDDING_MODEL,
        vector: result.vectors[i] as readonly number[],
        contentHash: j.contentHash,
      })),
    ),
  );
  return {
    embedded: jobs.length,
    pruned,
    costUsdMicros: result.costUsdMicros,
    budgetExhausted: false,
    skippedStale: 0,
  };
}

/** Embeds one user's facts that have no vector yet. Runs for the user, inside their RLS scope. */
export async function runEmbedFactsPass(
  deps: EmbedDeps,
  userId: string,
  options: { readonly limit?: number } = {},
): Promise<EmbedSummary> {
  const { data, embedder } = deps;
  const facts = await data.withUserTx(userId, (tx) =>
    listFactsToEmbed(tx, options.limit ?? DEFAULT_LIMIT),
  );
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
