/** The GitHub REST calls the merge tools make, through `gh api`, each answer validated (T-809). */
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import { verdictsIn, type Verdict } from './review.ts';

const REPO = process.env['GITHUB_REPOSITORY'] ?? 'coleseph/autopilot';

/**
 * The merge App's token (docs/runbooks/merge-queue.md). Unlike the workflow's own token it may land
 * changes to workflow files, and what it pushes or merges starts CI by itself. Undefined in a
 * session and before the App is set up.
 */
export const mergeToken = (): string | undefined => {
  const t = process.env['MERGE_TOKEN'];
  return t === '' ? undefined : t;
};

/** The environment for the calls that write code: the merge App when there is one. */
export const writerEnv = (): NodeJS.ProcessEnv => {
  const token = mergeToken();
  return token === undefined ? process.env : { ...process.env, GH_TOKEN: token };
};

export function api<T>(
  schema: z.ZodType<T>,
  path: string,
  extra: readonly string[] = [],
  env: NodeJS.ProcessEnv = process.env,
): T {
  const out = execFileSync('gh', ['api', `repos/${REPO}/${path}`, ...extra], {
    env,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return schema.parse(out.trim() === '' ? null : JSON.parse(out));
}

/** Every page of a list. */
function all<T>(item: z.ZodType<T>, path: string): T[] {
  const out: T[] = [];
  for (let page = 1; ; page += 1) {
    const sep = path.includes('?') ? '&' : '?';
    const rows = api(z.array(item), `${path}${sep}per_page=100&page=${page}`);
    out.push(...rows);
    if (rows.length < 100) return out;
  }
}

const Pull = z.object({
  number: z.number(),
  title: z.string(),
  body: z
    .string()
    .nullable()
    .transform((b) => b ?? ''),
  draft: z.boolean(),
  base: z.object({ ref: z.string() }),
  head: z.object({
    sha: z.string(),
    ref: z.string(),
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
  labels: z.array(z.object({ name: z.string() })).transform((l) => l.map((x) => x.name)),
});
export type Pull = z.infer<typeof Pull>;

export const pullRequest = (n: number): Pull => api(Pull, `pulls/${n}`);
export const openPulls = (): Pull[] => all(Pull, 'pulls?state=open&base=main');
export const fromThisRepo = (p: Pull): boolean => p.head.repo?.full_name === REPO;

const Issue = z.object({
  body: z.string().nullable(),
  created_at: z.string(),
  author_association: z.string(),
});
const Review = z.object({
  body: z.string().nullable(),
  submitted_at: z.string().optional(),
  author_association: z.string(),
});

export function verdicts(n: number): Verdict[] {
  return verdictsIn([
    ...all(Issue, `issues/${n}/comments`).map((c) => ({
      body: c.body ?? '',
      at: c.created_at,
      association: c.author_association,
    })),
    ...all(Review, `pulls/${n}/reviews`).map((c) => ({
      body: c.body ?? '',
      at: c.submitted_at ?? '',
      association: c.author_association,
    })),
  ]);
}

const Runs = z.object({
  check_runs: z.array(
    z.object({
      id: z.number(),
      name: z.string(),
      status: z.string(),
      conclusion: z.string().nullable(),
      started_at: z.string().nullish(),
      app: z.object({ slug: z.string() }).nullable(),
      details_url: z.string().nullable(),
    }),
  ),
});

function newest(
  sha: string,
  name: string,
  app: string,
): z.infer<typeof Runs>['check_runs'][number] | undefined {
  const { check_runs } = api(
    Runs,
    `commits/${sha}/check-runs?check_name=${encodeURIComponent(name)}&filter=latest&per_page=100`,
  );
  return check_runs
    .filter((r) => r.app?.slug === app)
    .sort((a, b) => a.id - b.id)
    .at(-1);
}

/** The newest result of a check on a commit: its conclusion, `pending`, or `missing`. */
export function checkResult(sha: string, name: string, app = 'github-actions'): string {
  const last = newest(sha, name, app);
  if (last === undefined) return 'missing';
  return last.status === 'completed' ? (last.conclusion ?? 'missing') : 'pending';
}

/**
 * Runs the failed jobs of a check's workflow run again. False when it did not: after three times, unless
 * `approvedAt` is later than the start of the last one, which then may not have read that approval.
 */
export function rerunFailed(sha: string, name: string, approvedAt?: string): boolean {
  const last = newest(sha, name, 'github-actions');
  const id = /\/actions\/runs\/(\d+)/u.exec(last?.details_url ?? '')?.[1];
  if (id === undefined) return false;
  const run = api(z.object({ run_attempt: z.number() }), `actions/runs/${id}`);
  // NaN, when either time is unknown, is not later.
  const unread = Date.parse(approvedAt ?? '') > Date.parse(last?.started_at ?? '');
  if (run.run_attempt > 3 && !unread) return false;
  rerun(Number(id));
  return true;
}

const Workflow = z.object({
  workflow_runs: z.array(z.object({ conclusion: z.string().nullable() })),
});

/** The conclusion of the last finished `ci` run on main (cancelled runs say nothing). */
export function mainResult(): string {
  const { workflow_runs } = api(
    Workflow,
    'actions/workflows/ci.yml/runs?branch=main&status=completed&per_page=20',
  );
  return workflow_runs.find((r) => r.conclusion !== 'cancelled')?.conclusion ?? 'missing';
}

export const isMerged = (n: number): boolean =>
  api(z.object({ merged: z.boolean() }), `pulls/${n}`).merged;

export function squashMerge(p: Pull): void {
  // Right after another merge GitHub answers "Base branch was modified" for a few seconds.
  for (let tries = 1; ; tries += 1) {
    try {
      api(
        z.object({ merged: z.literal(true) }),
        `pulls/${p.number}/merge`,
        [
          ...['-X', 'PUT', '-f', 'merge_method=squash', '-f', `sha=${p.head.sha}`],
          ...['-f', `commit_title=${p.title} (#${p.number})`],
        ],
        writerEnv(),
      );
      return;
    } catch (e) {
      if (tries === 3) throw e;
      execFileSync('sleep', [process.env['MERGE_RETRY_SECONDS'] ?? '5']);
    }
  }
}

export function dispatch(
  workflow: string,
  ref = 'main',
  inputs: Readonly<Record<string, string>> = {},
): void {
  api(z.null(), `actions/workflows/${workflow}/dispatches`, [
    ...['-X', 'POST', '-f', `ref=${ref}`],
    ...Object.entries(inputs).flatMap(([k, v]) => ['-f', `inputs[${k}]=${v}`]),
  ]);
}

const Run = z.object({
  id: z.number(),
  status: z.string(),
  conclusion: z.string().nullable(),
  run_attempt: z.number().default(1),
  display_title: z.string().default(''),
});
export type Run = z.infer<typeof Run>;

/** The runs of a workflow on a commit, oldest first. */
export function runsOn(workflow: string, sha: string): Run[] {
  const { workflow_runs } = api(
    z.object({ workflow_runs: z.array(Run) }),
    `actions/workflows/${workflow}/runs?head_sha=${sha}&per_page=20`,
  );
  return workflow_runs.sort((a, b) => a.id - b.id);
}

/** The newest run of a workflow on a commit. */
export const runOf = (workflow: string, sha: string): Run | undefined =>
  runsOn(workflow, sha).at(-1);

const Jobs = z.object({
  jobs: z.array(
    z.object({
      id: z.number().default(0),
      name: z.string(),
      conclusion: z.string().nullable().default(null),
      steps: z.array(z.object({ name: z.string(), conclusion: z.string().nullable() })).default([]),
    }),
  ),
});
export type Job = z.infer<typeof Jobs>['jobs'][number];

/** The jobs of a run's newest attempt, also of one that has not finished. */
export const jobsOf = (run: number): Job[] =>
  api(Jobs, `actions/runs/${run}/jobs?filter=latest&per_page=100`).jobs;

const Annotations = z.array(z.object({ path: z.string(), annotation_level: z.string() }));

/** The files that the failed jobs of a run point at. Empty when GitHub does not say. */
export function failedFiles(run: number): string[] {
  try {
    return jobsOf(run)
      .filter((j) => j.conclusion === 'failure')
      .flatMap((j) => api(Annotations, `check-runs/${j.id}/annotations?per_page=100`))
      .filter((a) => a.annotation_level === 'failure')
      .map((a) => a.path);
  } catch {
    return [];
  }
}

/** Runs the failed jobs of a run again. */
export function rerun(id: number): void {
  api(z.unknown(), `actions/runs/${id}/rerun-failed-jobs`, ['-X', 'POST']);
}

export function cancelRun(id: number): void {
  try {
    api(z.unknown(), `actions/runs/${id}/cancel`, ['-X', 'POST']);
  } catch {
    // It finished in the meantime.
  }
}

/** Pushes `commit`, which is here only, to a branch. Never forced, so it only ever adds. */
export function push(commit: string, branch: string): void {
  execFileSync(
    'git',
    [
      ...['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'],
      ...['push', '-q', 'origin', `${commit}:refs/heads/${branch}`],
    ],
    { env: writerEnv(), stdio: 'inherit' },
  );
}

/** Stops the `ci` runs on main that test another commit than `tip`; all of them without one. */
export function cancelRunsBefore(tip?: string): void {
  const Runs = z.object({ workflow_runs: z.array(Run.extend({ head_sha: z.string() })) });
  const { workflow_runs } = api(Runs, 'actions/workflows/ci.yml/runs?branch=main&per_page=20');
  for (const r of workflow_runs)
    if (r.status !== 'completed' && r.head_sha !== tip) cancelRun(r.id);
}

export function createBranch(name: string, sha: string): void {
  api(
    z.unknown(),
    'git/refs',
    ['-X', 'POST', '-f', `ref=refs/heads/${name}`, '-f', `sha=${sha}`],
    writerEnv(),
  );
}

export function deleteBranch(name: string): void {
  api(z.unknown(), `git/refs/heads/${name}`, ['-X', 'DELETE'], writerEnv());
}

/** Merges a commit into a branch on GitHub's side. The new commit, or undefined when it conflicts. */
export function mergeInto(branch: string, sha: string, message: string): string | undefined {
  try {
    return api(
      z.object({ sha: z.string() }),
      'merges',
      [
        ...['-X', 'POST', '-f', `base=${branch}`, '-f', `head=${sha}`],
        ...['-f', `commit_message=${message}`],
      ],
      writerEnv(),
    ).sha;
  } catch {
    return undefined;
  }
}

export function comments(n: number): string[] {
  return all(Issue, `issues/${n}/comments`).map((c) => c.body ?? '');
}

export function comment(n: number, body: string): void {
  api(z.object({ id: z.number() }), `issues/${n}/comments`, ['-X', 'POST', '-f', `body=${body}`]);
}

export function addLabel(n: number, label: string): void {
  api(z.unknown(), `issues/${n}/labels`, ['-X', 'POST', '-f', `labels[]=${label}`]);
}

/** Whether anyone ever put this label on it, so that taking it off again is respected. */
export function wasLabelled(n: number, label: string): boolean {
  const Event = z.object({ event: z.string(), label: z.object({ name: z.string() }).optional() });
  return all(Event, `issues/${n}/events`).some(
    (e) => e.event === 'labeled' && e.label?.name === label,
  );
}
