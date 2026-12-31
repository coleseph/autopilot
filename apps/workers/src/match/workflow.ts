/**
 * Match workflow `match.profile` (T-309 part 2, docs/design/T-309.md section 1): recall candidate
 * jobs for one profile, hard-filter and score them, and upsert `matches`.
 *
 * - Recall is the union of title-catalog hits and the nearest jobs to the profile's query vector
 *   (titles and skill names only, S1). The embedding call happens outside any transaction, and a
 *   budget stop, or no AI consent (T-924), falls back to title recall alone.
 * - Scoring is pure (`@autopilot/core` scoring) and runs in the same transaction that saves, so a
 *   retried step rewrites the same rows (idempotent upserts).
 * - Rerank (part 3): the top 20 scored jobs go to the low-effort Sonnet route with the profile's
 *   titles and skill names (S1) and the jobs' titles and requirements (S0). The model call happens
 *   outside any transaction; its fit fills the `rerank` component and its reason is stored as that
 *   component's note. Budget stops, refusals and invalid output leave the jobs "not reranked".
 * - Steps return ids and counts only: DBOS checkpoints hold no user data (TM-DB-06).
 * - T-705: `score_save` records the run's start (database clock, taken in `recall`) as the
 *   profile's `last_matched_at`, and `saveMatches` drops the profile's matches on closed jobs.
 */
import {
  applyRerank,
  LANE_POLICY_V2_VERSION,
  recallFilterFor,
  rerankRef,
  scoreFit,
  selectForRerank,
  type FitResult,
  type JobFacts,
} from '@autopilot/core';
import {
  loadJobFacts,
  loadJobTitles,
  loadSeekerFacts,
  markMatched,
  matchRunStartMs,
  onePerRole,
  recallJobs,
  saveMatches,
  staleLaneMatchJobs,
  titleCandidates,
  type DataAccess,
  type ScoredResult,
  type Tx,
} from '@autopilot/db';
import {
  EMBEDDING_MODEL,
  isLlmError,
  rerankMatches,
  type Embedder,
  type Gateway,
} from '@autopilot/llm-gateway';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { sendRouteOpen } from '../draft/place.js';
import { upgradeForProfile } from '../enrich/upgrade.js';
import { decideLanes, type LaneSettings } from './lanes.js';
import { placeMatches } from './placer.js';
import { upgradeRecalled } from './recall-upgrade.js';
import { defineWorkflow } from '../workflows/define.js';
import { step as runStep, type RetryPolicy } from '../workflows/steps.js';

import { currentOrigin } from '@autopilot/observability';
/** Recall sizes (design section 1): title hits plus the nearest vectors. */
export const TITLE_RECALL = 300;
export const VECTOR_RECALL = 200;
/** Most matches placed by an older lane policy that one run places again (T-956 part 5). */
const STALE_LANE_RECALL = 500;

/**
 * The run goes on without the model: the budget is used up, or the person has not allowed AI use
 * (T-924: titles and keywords only). An answer that could not be read fails the step, which retries.
 */
const WITHOUT_MODEL = ['over_budget', 'budget_unavailable', 'consent_required'] as const;
/** The model gave nothing usable: the jobs stay as they were scored. */
const NO_ANSWER = ['refused', 'schema_invalid', 'truncated'] as const;

export const DEFAULT_LANE_SETTINGS: LaneSettings = {
  readyAdapters: new Set(['greenhouse']),
  routeOpen: sendRouteOpen,
};

export interface MatchDeps {
  /** How a failed step is run again; the default is DEFAULT_RETRY. Tests make it quick. */
  readonly retry?: Partial<RetryPolicy>;
  readonly data: DataAccess;
  /** Defaults to DEFAULT_LANE_SETTINGS (the database switch of each hiring system). */
  readonly lane?: LaneSettings;
  readonly embedder: Embedder;
  /** Absent: matches stay "not reranked" (tests, or a deployment without model access). */
  readonly gateway?: Gateway;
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
      reranked: number;
      vectorRecall: boolean;
      /** T-956: applications the placer reserved in this run (0 without the person's approval). */
      placed: number;
    };

/** What the profile's query vector is built from: catalog titles, then skill names. S1 only. */
export function profileQueryText(titles: readonly string[], skills: readonly string[]): string {
  return `${titles.join('; ')}\nSkills: ${skills.slice(0, 60).join(', ')}`;
}

/** One line of posting text for the prompt: no line breaks, no field separators. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\r\n\t|]+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max) : flat;
}

/** The `seeker` field: target titles and skill names only (S1). */
export function rerankSeekerText(titles: readonly string[], skills: readonly string[]): string {
  return `Titles: ${titles.map((t) => oneLine(t, 120)).join('; ')}\nSkills: ${skills
    .slice(0, 80)
    .map((s) => oneLine(s, 60))
    .join(', ')}`;
}

/** The `jobs` field: `ref | title | requirements`, one job per line in `jobIds` order. */
export function rerankJobsText(
  jobIds: readonly string[],
  facts: ReadonlyMap<string, JobFacts>,
  titles: ReadonlyMap<string, string>,
): string {
  return jobIds
    .map((id, i) => {
      const reqs = (facts.get(id)?.requirements ?? [])
        .slice(0, 25)
        .map((r) => oneLine(r.text, 160))
        .join('; ');
      return `${rerankRef(i)} | ${oneLine(titles.get(id) ?? '', 200)} | ${reqs}`;
    })
    .join('\n');
}

/** `variant` only lets tests register several copies with different deps in one process. */
export function registerMatchProfile(deps: MatchDeps, variant?: string) {
  const now = deps.now ?? (() => new Date());
  const laneSettings = deps.lane ?? DEFAULT_LANE_SETTINGS;
  const step = <T>(name: string, fn: () => Promise<T>) =>
    runStep(name, fn, deps.retry === undefined ? {} : { retry: deps.retry });
  const sys = <T>(input: MatchProfileInput, name: string, fn: (tx: Tx) => Promise<T>) =>
    deps.data.withSystemTx(
      {
        scope: 'workflow_step',
        userId: input.userId,
        reason: `workflow ${DBOS.workflowID ?? ''} match_profile.${name}`.trim(),
        trace: currentOrigin(),
      },
      fn,
    );

  /** Step 1. Candidate job ids (S0), or skip when the profile is gone or archived. */
  const recall = (input: MatchProfileInput) =>
    step('recall', async () => {
      const loaded = await sys(input, 'recall.load', async (tx) => ({
        seeker: await loadSeekerFacts(tx, input.userId, input.profileId, now()),
        // The run's start on the database clock (T-705 D8), checkpointed with this step.
        startedAtMs: await matchRunStartMs(tx),
      }));
      const { seeker, startedAtMs } = loaded;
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
          if (!WITHOUT_MODEL.some((code) => isLlmError(err, code))) throw err;
        }
      }
      // T-831: what the person cannot get is left out inside the search, not after it.
      const filter = recallFilterFor(seeker.facts);
      const found = await sys(input, 'recall.query', async (tx) => {
        const byTitle = await titleCandidates(tx, seeker.titleIds, TITLE_RECALL, input.userId);
        const byVector =
          vector === null
            ? []
            : (
                await recallJobs(tx, vector, {
                  model: EMBEDDING_MODEL,
                  limit: VECTOR_RECALL,
                  userId: input.userId,
                  filter,
                })
              ).map((h) => h.jobId);
        // T-956 part 5: open matches placed by an older lane policy are scored and placed again,
        // also when they fell out of both recall sets. They are added after the one-per-role
        // choice, so a stored match is never left on the old policy because a copy was chosen.
        const stale = await staleLaneMatchJobs(tx, input.userId, input.profileId, {
          currentVersion: LANE_POLICY_V2_VERSION,
          limit: STALE_LANE_RECALL,
        });
        const chosen = await onePerRole(tx, [...new Set([...byTitle, ...byVector])]);
        return { ids: [...new Set([...chosen, ...stale])], byVector };
      });
      const ids = found.ids;
      return { jobIds: ids, byVector: found.byVector, vectorRecall: vector !== null, startedAtMs };
    });

  /**
   * Step 1b (T-831). The vector hits that have only rule-based fields get the model's fields before
   * scoring. Without a gateway, on a budget stop or a model failure they stay as they are and
   * are scored on their rule-based fields.
   */
  const recallUpgrade = (jobIds: readonly string[]) =>
    step('recall_upgrade', async () => {
      const gateway = deps.gateway;
      if (gateway === undefined || jobIds.length === 0) return 0;
      try {
        return (await upgradeRecalled({ data: deps.data, gateway }, jobIds)).upgraded;
      } catch (err) {
        if (isLlmError(err)) return 0;
        throw err;
      }
    });

  /**
   * Step 0 (T-713 AC 3). Gives the profile's target-title jobs the full enrichment first, so the
   * refresh below sees them. Counts only; a budget stop or a failure leaves them basic and the
   * refresh runs on what is already full.
   */
  const upgrade = (input: MatchProfileInput) =>
    step('upgrade', async () => {
      const gateway = deps.gateway;
      if (gateway === undefined) return 0;
      const seeker = await sys(input, 'upgrade.load', (tx) =>
        loadSeekerFacts(tx, input.userId, input.profileId, now()),
      );
      if (seeker === null) return 0;
      try {
        return (
          await upgradeForProfile({ data: deps.data, gateway }, seeker.titleIds, input.userId)
        ).upgraded;
      } catch (err) {
        if (isLlmError(err)) return 0;
        throw err;
      }
    });

  /** Step 2. Score every candidate and save in one transaction; returns counts. */
  const scoreSave = (input: MatchProfileInput, jobIds: readonly string[], startedAtMs: number) =>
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
        await saveMatches(
          tx,
          input.userId,
          input.profileId,
          await decideLanes(tx, input, scored, laneSettings, at),
          filtered,
        );
        await markMatched(tx, input.userId, input.profileId, startedAtMs);
        return {
          top: selectForRerank(scored),
          scored: scored.filter((s) => s.result.status === 'scored').length,
          knockedOut: scored.filter((s) => s.result.status === 'knocked_out').length,
          filtered: filtered.length,
        };
      }),
    );

  /**
   * Step 3. Rerank the top jobs and re-save them with the rerank component. Returns a count. The
   * model's answer never leaves this step, so the checkpoint holds no user data.
   */
  const rerank = (input: MatchProfileInput, top: readonly string[]) =>
    step('rerank', async () => {
      const gateway = deps.gateway;
      if (gateway === undefined || top.length === 0) return 0;
      const prompt = await sys(input, 'rerank.load', async (tx) => {
        const seeker = await loadSeekerFacts(tx, input.userId, input.profileId, now());
        if (seeker === null) return null;
        if (seeker.titleNames.length === 0 && seeker.facts.skills.length === 0) return null;
        const facts = new Map((await loadJobFacts(tx, top)).map((j) => [j.jobId, j] as const));
        const titles = await loadJobTitles(tx, top);
        const ids = top.filter((id) => facts.has(id) && titles.has(id));
        if (ids.length === 0) return null;
        return {
          ids,
          seeker: rerankSeekerText(seeker.titleNames, seeker.facts.skills),
          jobs: rerankJobsText(ids, facts, titles),
        };
      });
      if (prompt === null) return 0;
      let results;
      try {
        const r = await gateway.run(
          rerankMatches,
          { userId: input.userId },
          { seeker: prompt.seeker, jobs: prompt.jobs },
        );
        results = r.output.results;
      } catch (err) {
        if ([...WITHOUT_MODEL, ...NO_ANSWER].some((code) => isLlmError(err, code))) return 0;
        throw err;
      }
      const byJob = applyRerank(prompt.ids, results);
      if (byJob.size === 0) return 0;
      return sys(input, 'rerank.save', async (tx) => {
        const seeker = await loadSeekerFacts(tx, input.userId, input.profileId, now());
        if (seeker === null) return 0;
        const at = now();
        const scored: { jobId: string; result: ScoredResult }[] = [];
        for (const job of await loadJobFacts(tx, [...byJob.keys()])) {
          const r = scoreFit(job, seeker.facts, { now: at, rerank: byJob.get(job.jobId) ?? null });
          // Only jobs that are still scored take the rerank; anything else was saved by step 2.
          if (r.status === 'scored') scored.push({ jobId: job.jobId, result: r });
        }
        await saveMatches(
          tx,
          input.userId,
          input.profileId,
          await decideLanes(tx, input, scored, laneSettings, at),
          [],
        );
        return scored.length;
      });
    });

  return defineWorkflow(
    `match.profile${variant ? `.${variant}` : ''}`,
    MatchProfileInput,
    async (input): Promise<MatchProfileOutcome> => {
      await upgrade(input);
      const r = await recall(input);
      if ('skip' in r) return { status: 'skipped' };
      await recallUpgrade(r.byVector);
      const counts = await scoreSave(input, r.jobIds, r.startedAtMs);
      if (counts === null) return { status: 'skipped' };
      const { top, ...rest } = counts;
      const reranked = await rerank(input, top);
      // T-956 part 4: with the final scores stored, the placer reserves what is provisionally
      // Auto for a person whose approval names this profile. Counts only.
      const placed = await step('place', () =>
        placeMatches(deps.data, { ...input, now: now(), trace: currentOrigin() }),
      );
      return {
        status: 'done',
        candidates: r.jobIds.length,
        ...rest,
        reranked,
        vectorRecall: r.vectorRecall,
        placed: placed.status === 'placed' ? placed.reserved : 0,
      };
    },
  );
}
