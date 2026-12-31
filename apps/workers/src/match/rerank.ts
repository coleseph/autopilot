/**
 * The model's second opinion on the top matches (T-309 part 3), stored per job and asked again only
 * when what the model reads changes (T-979, docs/design/T-979.md D2 to D5).
 *
 * Pure text builders live here, with the one line each job gets in the prompt: the same function
 * builds the line for the prompt and for the key, so the key cannot miss a field that somebody adds
 * to the prompt later (D2). The model step itself is `askForRerank`.
 */
import {
  applyRerank,
  planRerankCalls,
  rerankDue,
  rerankKey,
  rerankRef,
  scoreFit,
  type Component,
  type JobFacts,
  type LaneDecision,
  type StoredRerank,
} from '@autopilot/core';
import {
  databaseNowMs,
  loadJobFacts,
  loadJobTitles,
  loadSeekerFacts,
  loadStoredReranks,
  saveMatches,
  saveRerank,
  type DataAccess,
  type RerankOutcome,
  type StoredRerankRow,
  type ScoredResult,
  type Tx,
} from '@autopilot/db';
import { isLlmError, rerankMatches, type ConsentPort, type Gateway } from '@autopilot/llm-gateway';
import { createHash } from 'node:crypto';

/** What a stored answer was about besides the seeker and the job line: the prompt, model, effort. */
export const RERANK_ROUTE = `${rerankMatches.prompt.version}|${rerankMatches.model}|${rerankMatches.effort}`;

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** One line of posting text for the prompt: no line breaks, no field separators. */
export function oneLine(text: string, max: number): string {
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

/** `title | requirements` for one job, exactly as the model sees it, without its ref. */
export function rerankJobLine(facts: JobFacts | undefined, title: string | undefined): string {
  const reqs = (facts?.requirements ?? [])
    .slice(0, 25)
    .map((r) => oneLine(r.text, 160))
    .join('; ');
  return `${oneLine(title ?? '', 200)} | ${reqs}`;
}

/** The `jobs` field: `ref | title | requirements`, one job per line in `jobIds` order. */
export function rerankJobsText(
  jobIds: readonly string[],
  facts: ReadonlyMap<string, JobFacts>,
  titles: ReadonlyMap<string, string>,
): string {
  return jobIds
    .map((id, i) => `${rerankRef(i)} | ${rerankJobLine(facts.get(id), titles.get(id))}`)
    .join('\n');
}

/** The key of what the model would read for this job and seeker (D2). */
export function rerankKeyOf(
  seekerText: string,
  job: JobFacts | undefined,
  title: string | undefined,
): string {
  return rerankKey(
    { route: RERANK_ROUTE, seekerText, jobLine: rerankJobLine(job, title) },
    sha256Hex,
  );
}

/**
 * The run goes on without the model: the budget is used up, or the person has not allowed AI use
 * (T-924). No try is counted, because the model never saw the jobs (D5).
 */
const WITHOUT_MODEL = ['over_budget', 'budget_unavailable', 'consent_required'] as const;
/** The model gave nothing usable for this group: a try that brought no answer (D5). */
const NO_ANSWER = ['refused', 'schema_invalid', 'truncated'] as const;

/** What the step needs from the workflow; passed in so this file does not import it. */
export interface RerankStepDeps {
  readonly data: DataAccess;
  readonly gateway: Gateway | undefined;
  /** Absent: stored answers are never applied and nothing is skipped (fail closed on cost, D8). */
  readonly consent: ConsentPort | undefined;
  readonly now: () => Date;
  readonly sys: <T>(
    input: { userId: string; profileId: string },
    name: string,
    fn: (tx: Tx) => Promise<T>,
  ) => Promise<T>;
  readonly decideLanes: (
    tx: Tx,
    input: { userId: string; profileId: string },
    jobs: readonly { jobId: string; result: ScoredResult }[],
    at: Date,
  ) => Promise<{ jobId: string; result: ScoredResult; lane: LaneDecision }[]>;
  /** Counts only (D7 of the design: `match.rerank.jobs` by outcome). */
  readonly count: (outcome: 'reused' | 'answered' | 'no_answer', n: number) => void;
}

/** True only when the person's consent can be read and is granted; an unreadable answer is false. */
export async function consentGranted(
  consent: ConsentPort | undefined,
  userId: string,
): Promise<boolean> {
  if (consent === undefined) return false;
  try {
    return await consent.isGranted(userId);
  } catch {
    return false;
  }
}

interface DueJob {
  readonly jobId: string;
  readonly key: string;
  readonly tries: number;
}

interface LoadedRerank {
  readonly seekerText: string;
  readonly ids: readonly string[];
  readonly facts: ReadonlyMap<string, JobFacts>;
  readonly titles: ReadonlyMap<string, string>;
  readonly stored: ReadonlyMap<string, StoredRerankRow>;
  readonly nowMs: number;
}

/** Which of the top jobs the model must read now (D4), and how many already hold an answer. */
function dueJobs(loaded: LoadedRerank): { due: DueJob[]; reused: number } {
  const due: DueJob[] = [];
  let reused = 0;
  for (const id of loaded.ids) {
    const key = rerankKeyOf(loaded.seekerText, loaded.facts.get(id), loaded.titles.get(id));
    const row = loaded.stored.get(id);
    const stored: StoredRerank | null =
      row === undefined
        ? null
        : {
            key: row.key,
            hasAnswer: row.answer !== null,
            tries: row.tries,
            triedAtMs: row.triedAtMs,
          };
    const d = rerankDue(key, stored, loaded.nowMs);
    if (d.due) due.push({ jobId: id, key, tries: d.tries });
    else if (d.why === 'reused') reused += 1;
  }
  return { due, reused };
}

/** Saves one group's answers, the match rows they change and the try records (D4 step 5). */
async function saveGroup(
  deps: RerankStepDeps,
  input: { userId: string; profileId: string },
  ordered: readonly DueJob[],
  done: ReadonlyMap<string, Component>,
): Promise<number> {
  return deps.sys(input, 'rerank.save', async (tx) => {
    const seeker = await loadSeekerFacts(tx, input.userId, input.profileId, deps.now());
    if (seeker === null) return 0;
    const at = deps.now();
    const scored: { jobId: string; result: ScoredResult }[] = [];
    for (const job of await loadJobFacts(tx, [...done.keys()])) {
      const r = scoreFit(job, seeker.facts, { now: at, rerank: done.get(job.jobId) ?? null });
      // Only jobs that are still scored take the rerank; anything else was saved by score_save.
      if (r.status === 'scored') scored.push({ jobId: job.jobId, result: r });
    }
    await saveMatches(
      tx,
      input.userId,
      input.profileId,
      await deps.decideLanes(tx, input, scored, at),
      [],
    );
    const outcomes: RerankOutcome[] = ordered.map((j) => ({
      jobId: j.jobId,
      key: j.key,
      answered: scored.some((s) => s.jobId === j.jobId),
    }));
    await saveRerank(tx, input.userId, input.profileId, outcomes);
    deps.count('answered', scored.length);
    deps.count('no_answer', outcomes.length - scored.length);
    return scored.length;
  });
}

/**
 * D4. Sends the jobs of the top that have no answer for what the model reads now, and stores each
 * group's answers in its own transaction. Returns how many jobs got an answer. The answers never
 * leave this function, so the step's checkpoint holds a count only.
 */
export async function askForRerank(
  deps: RerankStepDeps,
  input: { userId: string; profileId: string },
  top: readonly string[],
): Promise<number> {
  const gateway = deps.gateway;
  if (gateway === undefined || top.length === 0) return 0;
  // Consent is read before any transaction opens: the port may open its own.
  if (!(await consentGranted(deps.consent, input.userId))) return 0;
  const loaded = await deps.sys(input, 'rerank.load', async (tx) => {
    const seeker = await loadSeekerFacts(tx, input.userId, input.profileId, deps.now());
    if (seeker === null) return null;
    if (seeker.titleNames.length === 0 && seeker.facts.skills.length === 0) return null;
    const facts = new Map((await loadJobFacts(tx, top)).map((j) => [j.jobId, j] as const));
    const titles = await loadJobTitles(tx, top);
    const ids = top.filter((id) => facts.has(id) && titles.has(id));
    const stored = await loadStoredReranks(tx, input.userId, input.profileId, ids);
    return {
      seekerText: rerankSeekerText(seeker.titleNames, seeker.facts.skills),
      ids,
      facts,
      titles,
      stored,
      nowMs: await databaseNowMs(tx),
    };
  });
  if (loaded === null || loaded.ids.length === 0) return 0;
  const { due, reused } = dueJobs(loaded);
  deps.count('reused', reused);
  let answered = 0;
  for (const group of planRerankCalls(due)) {
    const jobs = due.filter((d) => group.includes(d.jobId));
    // Refs j1..jN run over this group only, so the same job can carry another ref next time.
    const ordered = group.map((id) => jobs.find((j) => j.jobId === id) as DueJob);
    let byJob: ReturnType<typeof applyRerank> | null;
    try {
      const r = await gateway.run(
        rerankMatches,
        { userId: input.userId },
        {
          seeker: loaded.seekerText,
          jobs: rerankJobsText(group, loaded.facts, loaded.titles),
        },
      );
      byJob = applyRerank(group, r.output.results);
    } catch (err) {
      if (WITHOUT_MODEL.some((code) => isLlmError(err, code))) break;
      if (!NO_ANSWER.some((code) => isLlmError(err, code))) throw err;
      byJob = null;
    }
    // The answer was paid for, but a withdrawal while it was on its way means it is not kept (D8).
    if (!(await consentGranted(deps.consent, input.userId))) break;
    const done: NonNullable<typeof byJob> = byJob ?? new Map<string, Component>();
    answered += await saveGroup(deps, input, ordered, done);
  }
  return answered;
}
