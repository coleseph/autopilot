/**
 * The merge queue (T-809). GitHub's own queue needs an organization-owned repository, so this does
 * the ordering: it lands pull requests labelled `merge-queue`, lowest number first, one at a time,
 * and re-reads main after each.
 *
 *   pnpm merge:next [--dry-run]
 *
 * .github/workflows/merge-queue.yml runs it from main every ten minutes. It never pushes to a branch
 * and never runs a pull request's code.
 */
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { changesBetween, fingerprint, git } from './diff.ts';
import * as github from './github.ts';
import { isGenerated } from './prep.ts';
import { approvalFor, testChangesReason, type Approval } from './review.ts';
import { lockBetween } from './test-lock.ts';

export const QUEUE_LABEL = 'merge-queue';
/** Lets the pull request that repairs a red main through. */
export const REPAIR_LABEL = 'fixes-main';
/**
 * Two checks are called CodeQL: the job, which passes when the analysis ran, and the code-scanning
 * result, which fails on a new alert. Both must pass.
 */
export const REQUIRED_CHECKS = [
  { label: 'ci-ok', name: 'ci-ok', app: 'github-actions' },
  { label: 'CodeQL', name: 'CodeQL', app: 'github-actions' },
  { label: 'CodeQL alerts', name: 'CodeQL', app: 'github-advanced-security' },
] as const;

/** Doc 09 section 3: a change here needs the watchdog's review whatever the item's size. */
const CARRIERS =
  /^(packages\/(db|crypto|llm-gateway|ats-core)\/|packages\/core\/src\/(state-machine|policy|provenance)\/|apps\/extension\/src\/background|infra\/)/u;
export const isCarrier = (path: string): boolean => CARRIERS.test(path);

/** Workspace directory to the workspace directories it depends on, directly or not. */
export type Deps = ReadonlyMap<string, ReadonlySet<string>>;

const Manifest = z.object({
  name: z.string(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
});

export function workspaceDeps(root: string): Deps {
  const dirs = ['apps', 'packages'].flatMap((d) =>
    readdirSync(`${root}/${d}`).map((n) => `${d}/${n}`),
  );
  const manifests = new Map(
    dirs.map((d) => [
      d,
      Manifest.parse(JSON.parse(readFileSync(`${root}/${d}/package.json`, 'utf8'))),
    ]),
  );
  const dirOf = new Map([...manifests].map(([d, m]) => [m.name, d]));
  const direct = (d: string): string[] => {
    const m = manifests.get(d);
    return Object.keys({ ...m?.dependencies, ...m?.devDependencies }).flatMap(
      (n) => dirOf.get(n) ?? [],
    );
  };
  const closure = (d: string): Set<string> => {
    const seen = new Set<string>();
    const todo = direct(d);
    for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
      if (seen.has(next)) continue;
      seen.add(next);
      todo.push(...direct(next));
    }
    return seen;
  };
  return new Map(dirs.map((d) => [d, closure(d)]));
}

/** `docs`, a workspace directory, or `shared` for anything that can affect every workspace. */
function areaOf(path: string): string {
  const m = /^(apps|packages)\/[^/]+/u.exec(path);
  if (m !== null) return m[0];
  return path.startsWith('docs/') || /^[^/]+\.md$/u.test(path) ? 'docs' : 'shared';
}

/**
 * Whether what landed on main since the branch last took it could break the branch: a file both
 * changed, the same workspace, or one that the other builds on. Such a branch must be tested again
 * on the new main. Everything else may land on the result it has.
 */
export function overlap(
  ours: readonly string[],
  landed: readonly string[],
  deps: Deps,
): string | undefined {
  const mine = new Set(ours);
  const both = landed.find((p) => mine.has(p));
  if (both !== undefined) return both;
  const a = new Set(ours.map(areaOf).filter((x) => x !== 'docs'));
  const b = new Set(landed.map(areaOf).filter((x) => x !== 'docs'));
  if (a.size === 0 || b.size === 0) return undefined;
  if (a.has('shared') || b.has('shared')) return 'shared build or CI files';
  for (const x of a)
    for (const y of b)
      if (x === y || deps.get(x)?.has(y) === true || deps.get(y)?.has(x) === true)
        return x === y ? x : `${x} and ${y}`;
  return undefined;
}

export interface Facts {
  readonly labels: readonly string[];
  readonly draft: boolean;
  readonly fromThisRepo: boolean;
  readonly checks: Readonly<Record<string, string>>;
  readonly mainResult: string;
  /** What overlaps with commits the branch has not taken, if anything. */
  readonly overlap: string | undefined;
  /** Undefined when the change needs no review. */
  readonly review: Approval | undefined;
  /** The test-lock job failed before the reason and the approval it wants were there. */
  readonly lockIsStale: boolean;
}

export type Decision =
  | { readonly do: 'merge' }
  | { readonly do: 'wait'; readonly why: string }
  | { readonly do: 'rerun'; readonly why: string }
  /** The branch owner has something to do; the queue says so once per commit. */
  | { readonly do: 'tell'; readonly why: string };

export function decide(f: Facts): Decision {
  if (!f.fromThisRepo) return { do: 'wait', why: 'comes from a fork' };
  if (f.draft) return { do: 'wait', why: 'is a draft' };
  if (f.overlap !== undefined)
    return {
      do: 'tell',
      why: `main moved in ${f.overlap}. Run \`pnpm merge:prep --queue\` on the branch.`,
    };
  if (f.review?.ok === false) return { do: 'wait', why: f.review.why };
  if (f.lockIsStale && f.checks['ci-ok'] === 'failure')
    return { do: 'rerun', why: 'the test lock failed before the approval was written' };
  for (const [name, result] of Object.entries(f.checks)) {
    if (result === 'pending' || result === 'missing')
      return { do: 'wait', why: `${name} is ${result}` };
    if (result !== 'success')
      return { do: 'tell', why: `${name} finished as ${result}. Fix it and push.` };
  }
  if (f.mainResult !== 'success' && !f.labels.includes(REPAIR_LABEL))
    return {
      do: 'wait',
      why: `ci on main is ${f.mainResult}; only a pull request labelled \`${REPAIR_LABEL}\` can land`,
    };
  return { do: 'merge' };
}

const names = (base: string, head: string): string[] =>
  git(['diff', '--name-only', '--no-renames', base, head])
    .split('\n')
    .filter((l) => l !== '');

const ownWork = (sha: string): string =>
  fingerprint(changesBetween('origin/main', sha).filter((c) => !isGenerated(c.path)));

function factsOf(p: github.Pull, deps: Deps, mainResult: string): Facts {
  const { sha } = p.head;
  git(['fetch', '-q', 'origin', sha]);
  const base = git(['merge-base', 'origin/main', sha]).trim();
  const ours = names(base, sha);
  const lock = lockBetween('origin/main', sha);
  const needsReview = lock.held.length > 0 || ours.some(isCarrier);
  const print = needsReview ? ownWork(sha) : '';
  const review = needsReview
    ? approvalFor(github.verdicts(p.number), (at) => ownWork(at) === print, lock.held.length > 0)
    : undefined;
  return {
    labels: p.labels,
    draft: p.draft,
    fromThisRepo: true,
    checks: Object.fromEntries(
      REQUIRED_CHECKS.map((c) => [c.label, github.checkResult(sha, c.name, c.app)]),
    ),
    mainResult,
    overlap: overlap(ours, names(base, 'origin/main'), deps),
    review,
    lockIsStale:
      lock.held.length > 0 &&
      review?.ok === true &&
      testChangesReason(p.body) !== undefined &&
      github.checkResult(sha, 'test-lock') === 'failure',
  };
}

function tell(p: github.Pull, why: string): void {
  const mark = `<!-- merge-queue ${p.head.sha} -->`;
  if (github.comments(p.number).some((c) => c.includes(mark))) return;
  github.comment(
    p.number,
    `${mark}\nMerge queue: ${why}\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_`,
  );
}

const log = (line: string): void => {
  console.log(line);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined) appendFileSync(summary, `${line}\n\n`);
};

/** Lands the first pull request that can land. False when none can. */
function landOne(dryRun: boolean): boolean {
  git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const deps = workspaceDeps(process.cwd());
  const queue = github
    .openPulls()
    .filter((p) => p.labels.includes(QUEUE_LABEL))
    .sort(
      (a, b) =>
        Number(b.labels.includes(REPAIR_LABEL)) - Number(a.labels.includes(REPAIR_LABEL)) ||
        a.number - b.number,
    );
  const mainResult = github.mainResult();
  for (const p of queue) {
    if (!github.fromThisRepo(p)) continue;
    const d = decide(factsOf(p, deps, mainResult));
    log(`#${p.number} ${d.do}${d.do === 'merge' ? '' : `: ${d.why}`}`);
    if (d.do === 'tell' && !dryRun) tell(p, d.why);
    if (d.do === 'rerun' && !dryRun && !github.rerunFailed(p.head.sha, 'test-lock'))
      tell(p, 'the test lock still fails after three re-runs. Read its log.');
    if (d.do !== 'merge') continue;
    if (dryRun) return false;
    try {
      github.squashMerge(p);
      return true;
    } catch {
      // The workflow's token may not change workflow files; a session's own token can.
      log(
        `#${p.number} could not be merged with this token: run \`pnpm merge:next\` from a session`,
      );
    }
  }
  return false;
}

function main(): void {
  const dryRun = process.argv.includes('--dry-run');
  let landed = 0;
  while (landOne(dryRun)) landed += 1;
  log(`merge queue: ${landed} landed`);
  // Merges made with the workflow's own token do not start push workflows, so start them here.
  if (landed > 0 && process.env['GITHUB_ACTIONS'] === 'true')
    for (const w of ['ci.yml', 'codeql.yml', 'setup-cloud.yml']) github.dispatch(w);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
