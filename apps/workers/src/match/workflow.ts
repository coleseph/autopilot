/**
 * Match workflow `match.profile` (T-309 part 2, docs/design/T-309.md section 1): recall candidate
 * jobs for one profile, hard-filter and score them, and upsert `matches`.
 *
 * - Recall is the union of title-catalog hits and the nearest jobs to the profile's query vector
 *   (titles and skill names only, S1). The embedding call happens outside any transaction, and a
 *   budget stop falls back to title recall alone.
 * - Scoring is pure (`@autopilot/core` scoring) and runs in the same transaction that saves, so a
 *   retried step rewrites the same rows (idempotent upserts).
 * - Steps return ids and counts only: DBOS checkpoints hold no user data (TM-DB-06).
 */
import { scoreFit, type FitResult } from '@autopilot/core';
import {
  loadJobFacts,
  loadSeekerFacts,
  recallJobs,
  saveMatches,
  titleCandidates,
  type DataAccess,
  type ScoredResult,
  type Tx,
} from '@autopilot/db';
import { EMBEDDING_MODEL, isLlmError, type Embedder } from '@autopilot/llm-gateway';
import { currentTraceId } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow } from '../workflows/define.js';
import { step } from '../workflows/steps.js';

/** Recall sizes (design section 1): title hits plus the nearest vectors. */
export const TITLE_RECALL = 300;
export const VECTOR_RECALL = 200;

export interface MatchDeps {
  readonly data: DataAccess;
  readonly embedder: Embedder;
  readonly now?: () => Date;
}

export const MatchProfileInput = z.object({ userId: z.uuid(), profileId: z.uuid() });
export type MatchProfileInput = z.infer<typeof MatchProfileInput>;

export type MatchProfileOutcome =
  | { status: 'skipped' }
  | {
      status: 'done';
      candidates: number;
      scored: number;
      knockedOut: number;
      filtered: number;
      vectorRecall: boolean;
    };

/** What the profile's query vector is built from: catalog titles, then skill names. S1 only. */
export function profileQueryText(titles: readonly string[], skills: readonly string[]): string {
  return `${titles.join('; ')}\nSkills: ${skills.slice(0, 60).join(', ')}`;
}

/** `variant` only lets tests register several copies with different deps in one process. */
export function registerMatchProfile(deps: MatchDeps, variant?: string) {
  const now = deps.now ?? (() => new Date());
  const sys = <T>(input: MatchProfileInput, name: string, fn: (tx: Tx) => Promise<T>) =>
    deps.data.withSystemTx(
      {
        scope: 'workflow_step',
        userId: input.userId,
        reason: `workflow ${DBOS.workflowID ?? ''} match_profile.${name}`.trim(),
        traceId: currentTraceId() ?? `wf:${DBOS.workflowID ?? 'none'}`,
      },
      fn,
    );

  /** Step 1. Candidate job ids (S0), or skip when the profile is gone or archived. */
  const recall = (input: MatchProfileInput) =>
    step('recall', async () => {
      const seeker = await sys(input, 'recall.load', (tx) =>
        loadSeekerFacts(tx, input.userId, input.profileId, now()),
      );
      if (seeker === null) return { skip: true as const };
      let vector: readonly number[] | null = null;
      if (seeker.titleNames.length > 0 || seeker.facts.skills.length > 0) {
        try {
          const r = await deps.embedder.embed(
            'userQuery',
            { userId: input.userId },
            [profileQueryText(seeker.titleNames, seeker.facts.skills)],
            'query',
          );
          vector = r.vectors[0] ?? null;
        } catch (err) {
          if (!isLlmError(err, 'over_budget') && !isLlmError(err, 'budget_unavailable')) throw err;
        }
      }
      const ids = await sys(input, 'recall.query', async (tx) => {
        const byTitle = await titleCandidates(tx, seeker.titleIds, TITLE_RECALL);
        const byVector =
          vector === null
            ? []
            : (
                await recallJobs(tx, vector, {
                  model: EMBEDDING_MODEL,
                  limit: VECTOR_RECALL,
                })
              ).map((h) => h.jobId);
        return [...new Set([...byTitle, ...byVector])];
      });
      return { jobIds: ids, vectorRecall: vector !== null };
    });

  /** Step 2. Score every candidate and save in one transaction; returns counts. */
  const scoreSave = (input: MatchProfileInput, jobIds: readonly string[]) =>
    step('score_save', () =>
      sys(input, 'score_save', async (tx) => {
        const seeker = await loadSeekerFacts(tx, input.userId, input.profileId, now());
        if (seeker === null) return null;
        const jobs = await loadJobFacts(tx, jobIds);
        const at = now();
        const scored: { jobId: string; result: ScoredResult }[] = [];
        const filtered: { jobId: string; reason: string; weightsVersion: string }[] = [];
        for (const job of jobs) {
          const r: FitResult = scoreFit(job, seeker.facts, { now: at });
          if (r.status === 'filtered')
            filtered.push({ jobId: job.jobId, reason: r.reason, weightsVersion: r.weightsVersion });
          else scored.push({ jobId: job.jobId, result: r });
        }
        await saveMatches(tx, input.userId, input.profileId, scored, filtered);
        return {
          scored: scored.filter((s) => s.result.status === 'scored').length,
          knockedOut: scored.filter((s) => s.result.status === 'knocked_out').length,
          filtered: filtered.length,
        };
      }),
    );

  return defineWorkflow(
    `match.profile${variant ? `.${variant}` : ''}`,
    MatchProfileInput,
    async (input): Promise<MatchProfileOutcome> => {
      const r = await recall(input);
      if ('skip' in r) return { status: 'skipped' };
      const counts = await scoreSave(input, r.jobIds);
      if (counts === null) return { status: 'skipped' };
      return {
        status: 'done',
        candidates: r.jobIds.length,
        ...counts,
        vectorRecall: r.vectorRecall,
      };
    },
  );
}
