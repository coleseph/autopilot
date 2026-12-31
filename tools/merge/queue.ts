/**
 * The merge queue (T-809). GitHub's own queue needs an organization-owned repository, so this does
 * the ordering. It lands pull requests labelled `merge-queue`, lowest number first. One that nothing
 * on main has touched since its own `ci` run lands at once; the others are tested together (train.ts).
 *
 *   pnpm merge:next [--dry-run]
 *
 * .github/workflows/merge-queue.yml runs it from main after each `ci` run and every ten minutes. It
 * never runs a pull request's code. There it also labels approved pull requests, and has merge-prep.yml
 * prepare those that conflict with main, once the merge App is set up.
 */
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { isRenumberOnly } from './carry.ts';
import { fileAt, git } from './diff.ts';
import * as github from './github.ts';
import { JOURNAL } from './prep.ts';
import { prepStopped } from './publish.ts';
import { extendsMain, Journal } from './renumber.ts';
import { approvalFor, reviewsFor, testChangesReason, type Approval } from './review.ts';
import { lockBetween } from './test-lock.ts';
import { sameChangeBefore } from './took-main.ts';
import * as train from './train.ts';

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
  /** It no longer merges into main without a decision. */
  readonly conflict: boolean;
  /**
   * `auto` when merge-prep.yml can take main into the branch, `stopped` when it tried on this commit
   * and could not. Absent when only a session can do it.
   */
  readonly prep?: 'auto' | 'stopped';
  /** Undefined when the change needs no review. */
  readonly review: Approval | undefined;
  /** The test-lock job failed before the reason and the approval it wants were there. */
  readonly lockIsStale: boolean;
  /** It rewrites journal entries of migrations that main already has. */
  readonly journalRewritten?: boolean;
  /** The tests of slow.yml on this commit. Absent when they are not its own to run (see slowTests). */
  readonly slow?: SlowTests;
  /** This commit already failed on its own on top of main. */
  readonly rejected: boolean;
}

/** `retry`: they failed, but only once. */
export type SlowTests = 'missing' | 'retry' | train.TestResult;

export type Decision =
  /** Ready: it lands now, or in a train when main moved under it. */
  | { readonly do: 'merge' }
  | { readonly do: 'wait'; readonly why: string }
  | { readonly do: 'rerun'; readonly why: string }
  /** Everything else is fine, so its slow tests are worth their time now. */
  | { readonly do: 'slow'; readonly why: string }
  /** merge-prep.yml takes main into the branch. */
  | { readonly do: 'prep'; readonly why: string }
  /** The branch owner has something to do; the queue says so once per commit. */
  | { readonly do: 'tell'; readonly why: string };

export function decide(f: Facts): Decision {
  if (!f.fromThisRepo) return { do: 'wait', why: 'comes from a fork' };
  if (f.draft) return { do: 'wait', why: 'is a draft' };
  if (f.conflict && f.prep !== undefined) {
    // Every push costs a full `ci` run, so an unreviewed one waits.
    if (f.review?.ok === false)
      return { do: 'wait', why: `${f.review.why}, and it conflicts with main` };
    if (f.prep === 'stopped')
      return { do: 'wait', why: 'its conflict with main needs a decision (see the comment there)' };
    return { do: 'prep', why: 'it conflicts with main' };
  }
  if (f.conflict)
    return {
      do: 'tell',
      why: 'this conflicts with main. Run `pnpm merge:prep --queue` on the branch.',
    };
  if (f.journalRewritten === true)
    return {
      do: 'tell',
      why: 'this changes journal entries of migrations that are already on main. Restore them.',
    };
  if (f.rejected) return { do: 'wait', why: 'its tests fail on top of the current main' };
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
  if (f.slow === 'missing' || f.slow === 'cancelled')
    return { do: 'slow', why: 'starting its slow tests' };
  if (f.slow === 'retry')
    return { do: 'slow', why: 'its slow tests failed, running the failed ones once more' };
  if (f.slow === 'pending') return { do: 'wait', why: 'its slow tests are running' };
  if (f.slow === 'failure')
    return { do: 'tell', why: 'the slow tests (workflow `slow`) failed. Fix it and push.' };
  return { do: 'merge' };
}

const names = (base: string, head: string): string[] =>
  git(['diff', '--name-only', '--no-renames', base, head])
    .split('\n')
    .filter((l) => l !== '');

/** The files a pull request changes. */
const changedBy = (sha: string): string[] =>
  names(git(['merge-base', 'origin/main', sha]).trim(), sha);

/**
 * Whether a verdict at `at` still covers `head`. A verdict carried to a newer head is logged with both
 * commits, once each, so the queue run shows every review it relied on that was not given at the head.
 */
function sameChangeAs(pull: number, head: string): (at: string) => boolean {
  const said = new Set<string>();
  return (at) => {
    if (head.startsWith(at)) return true;
    const same = isRenumberOnly('origin/main', at, head);
    if (same && !said.has(at)) {
      said.add(at);
      log(
        `#${String(pull)} review at ${at} carried to ${head.slice(0, 12)}: only main, migration numbers and generated files changed`,
      );
    }
    return same;
  };
}

/** Whether merging `sha` into main needs a person or `merge:prep`. */
function conflictsWithMain(sha: string): boolean {
  try {
    git(['merge-tree', '--write-tree', 'origin/main', sha]);
    return false;
  } catch {
    return true;
  }
}

/** The approvals leave the journal out, because `merge:prep` rebuilds it, so it is checked here. */
function rewritesJournal(sha: string): boolean {
  const base = git(['merge-base', 'origin/main', sha]).trim();
  const [before, after] = [base, sha].map((ref) => fileAt(ref, JOURNAL));
  if (before === undefined || before === after) return false;
  const read = (text: string): Journal => Journal.parse(JSON.parse(text));
  return after === undefined || !extendsMain(read(before), read(after));
}

const SLOW = '.github/workflows/slow.yml';

/**
 * How a pull request's slow tests stand (slow.yml). `docs` needs none. `train` means that a train runs
 * them, not the branch: it is older than slow.yml, so GitHub cannot run it there, or it only took main
 * since they passed (T-887).
 */
function slowTests(sha: string): SlowTests | 'docs' | 'train' {
  if (changedBy(sha).every((f) => areaOf(f) === 'docs')) return 'docs';
  if (git(['ls-tree', '--name-only', sha, '--', SLOW]) === '') return 'train';
  if (train.failedOnce('slow.yml', sha) !== undefined) return 'retry';
  const result = train.resultOf('slow.yml', sha);
  if (result !== undefined && result !== 'cancelled') return result;
  const passed = (at: string): boolean => train.resultOf('slow.yml', at) === 'success';
  return sameChangeBefore('origin/main', sha, passed) === undefined ? 'missing' : 'train';
}

/** Design documents, which no code and no test reads. tools/ci/light.sh has the same rule. */
const isDesign = (path: string): boolean => /^docs\/design\/[^/]+\.md$/u.test(path);

/**
 * Whether a pull request may land only on the train. `ci` leaves most jobs out when a branch only took
 * main since the same change passed (T-887). The rule here is wider and asks nobody: a branch that ever
 * took main without changing its own work rides, whether its run was whole or not.
 */
const rides = (sha: string): boolean =>
  slowTests(sha) === 'train' ||
  (!changedBy(sha).every(isDesign) && sameChangeBefore('origin/main', sha) !== undefined);

/** What the phone app is built from. */
const PHONE =
  /^(apps\/mobile\/|packages\/(contracts|core|app-client)\/|pnpm-(lock|workspace)\.yaml$)/u;

/**
 * The image builds and the phone's emulator and iOS builds go along. They are shown on the pull request
 * but do not hold it (images.yml, mobile.yml, mobile-ios.yml).
 */
function startSlowTests(p: github.Pull): void {
  const again = train.failedOnce('slow.yml', p.head.sha);
  if (again !== undefined) {
    github.rerun(again);
    return;
  }
  github.dispatch('slow.yml', p.head.ref);
  const changed = changedBy(p.head.sha);
  if (changed.some((f) => /^(apps|packages)\//u.test(f))) github.dispatch('images.yml', p.head.ref);
  if (changed.some((f) => PHONE.test(f)))
    for (const w of ['mobile.yml', 'mobile-ios.yml']) github.dispatch(w, p.head.ref);
}

const rejectMark = (sha: string): string => `<!-- merge-queue rejected ${sha} -->`;

function factsOf(p: github.Pull, mainResult: string): Facts {
  const { sha } = p.head;
  const lock = lockBetween('origin/main', sha);
  const held = lock.held.length > 0;
  const comments = github.comments(p.number);
  const slow = slowTests(sha);
  const review = reviewsFor(
    {
      number: p.number,
      needsWatchdog: held || changedBy(sha).some(isCarrier),
      testChanges: held,
    },
    github.verdicts(p.number),
    sameChangeAs(p.number, sha),
  );
  return {
    labels: p.labels,
    draft: p.draft,
    fromThisRepo: true,
    checks: Object.fromEntries(
      REQUIRED_CHECKS.map((c) => [c.label, github.checkResult(sha, c.name, c.app)]),
    ),
    mainResult,
    conflict: conflictsWithMain(sha),
    ...(github.mergeToken() === undefined
      ? {}
      : { prep: prepStopped(comments, sha) ? ('stopped' as const) : ('auto' as const) }),
    review,
    journalRewritten: rewritesJournal(sha),
    ...(slow === 'docs' || slow === 'train' ? {} : { slow }),
    lockIsStale:
      held &&
      review?.ok === true &&
      testChangesReason(p.body) !== undefined &&
      github.checkResult(sha, 'test-lock') === 'failure',
    rejected: comments.some((c) => c.includes(rejectMark(sha))),
  };
}

function tell(p: github.Pull, why: string, mark = `<!-- merge-queue ${p.head.sha} -->`): void {
  if (github.comments(p.number).some((c) => c.includes(mark))) return;
  github.comment(
    p.number,
    `${mark}\nMerge queue: ${why}\n\n---\n_Generated by [Claude Code](https://claude.ai/code)_`,
  );
}

const inActions = process.env['GITHUB_ACTIONS'] === 'true';

const log = (line: string): void => {
  console.log(line);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary !== undefined) appendFileSync(summary, `${line}\n\n`);
};

const mainSha = (): string => git(['rev-parse', 'origin/main']).trim();
const isRepair = (p: github.Pull): boolean => p.labels.includes(REPAIR_LABEL);

/**
 * Puts an approved pull request in the queue when its author did not. Only once: a label that someone
 * took off stays off. One that needs no review is labelled by its author, because nobody else has said
 * that it is finished.
 */
function enqueueApproved(pulls: readonly github.Pull[]): github.Pull[] {
  const free = pulls.filter((p) => !p.draft && !p.labels.includes(QUEUE_LABEL));
  if (free.length > 0) git(['fetch', '-q', 'origin', ...free.map((p) => p.head.sha)]);
  return free.filter((p) => {
    const approved = approvalFor(
      github.verdicts(p.number),
      sameChangeAs(p.number, p.head.sha),
      false,
    );
    if (!approved.ok || github.wasLabelled(p.number, QUEUE_LABEL)) return false;
    github.addLabel(p.number, QUEUE_LABEL);
    log(`#${p.number} approved, so it joins the queue`);
    return true;
  });
}

/** The queued pull requests that may land, in order. Says what the others still need. */
function readyPulls(dryRun: boolean): github.Pull[] {
  git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const pulls = github.openPulls().filter((p) => github.fromThisRepo(p));
  const joined = inActions && !dryRun ? enqueueApproved(pulls) : [];
  const queue = [...pulls.filter((p) => p.labels.includes(QUEUE_LABEL)), ...joined].sort(
    (a, b) => Number(isRepair(b)) - Number(isRepair(a)) || a.number - b.number,
  );
  if (queue.length > 0) git(['fetch', '-q', 'origin', ...queue.map((p) => p.head.sha)]);
  const mainResult = github.mainResult();
  return queue.filter((p) => {
    const d = decide(factsOf(p, mainResult));
    log(`#${p.number} ${d.do === 'merge' ? 'ready' : `${d.do}: ${d.why}`}`);
    if (d.do === 'tell' && !dryRun) tell(p, d.why);
    if (d.do === 'slow' && !dryRun) startSlowTests(p);
    if (d.do === 'prep' && !dryRun)
      github.dispatch('merge-prep.yml', 'main', { pull: String(p.number) });
    if (d.do === 'rerun' && !dryRun && !github.rerunFailed(p.head.sha, 'test-lock'))
      tell(p, 'the test lock still fails after three re-runs. Read its log.');
    return d.do === 'merge';
  });
}

/** False when it did not land, such as when this token may not change workflow files. */
function land(p: github.Pull): boolean {
  try {
    github.squashMerge(p);
  } catch {
    // The merge may have gone through and only its answer got lost.
    if (!github.isMerged(p.number)) {
      log(
        `#${p.number} could not be merged with this token: run \`pnpm merge:next\` from a session`,
      );
      return false;
    }
  }
  log(`#${p.number} landed`);
  return true;
}

/** The ready pull requests that nothing on main has touched since they were tested. */
function untouched(ready: readonly github.Pull[]): github.Pull[] {
  const deps = workspaceDeps(process.cwd());
  return ready.filter((p) => {
    if (rides(p.head.sha)) return false;
    const base = git(['merge-base', 'origin/main', p.head.sha]).trim();
    return overlap(changedBy(p.head.sha), names(base, 'origin/main'), deps) === undefined;
  });
}

/** The workflow's own token cannot put a workflow change on the train or on main; the App's can. */
const canRide = (p: github.Pull): boolean =>
  !inActions ||
  github.mergeToken() !== undefined ||
  !changedBy(p.head.sha).some((f) => f.startsWith('.github/workflows/'));

const carries = (t: train.Train, p: github.Pull): boolean =>
  t.cars.some((c) => c.number === p.number);

function start(ready: readonly train.Car[]): void {
  const on = train.buildTrain(ready, mainSha(), log);
  log(`train: testing ${on.map((c) => `#${c.number}`).join(', ') || 'nothing'}`);
}

/** Moves the running train along. Returns how many landed, or undefined when the track is free. */
function runTrain(t: train.Train, ready: readonly github.Pull[]): number | undefined {
  const heads = new Map(ready.map((p) => [p.number, p.head.sha]));
  const step = train.nextStep(t, mainSha(), heads, () => train.testTrain(t.head));
  log(`train ${t.cars.map((c) => `#${c.number}`).join(', ')}: ${step.do}`);
  if (step.do === 'wait') return 0;
  if (step.do === 'land' && !ready.filter((p) => carries(t, p)).every(canRide)) {
    log('train: it changes workflow files, so land it with `pnpm merge:next` from a session');
    return 0;
  }
  if (step.do === 'land') {
    const cars = t.cars.flatMap((c) => ready.find((p) => p.number === c.number) ?? []);
    let landed = 0;
    for (const p of cars) {
      if (!land(p)) break;
      landed += 1;
    }
    train.dropTrain(t);
    git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    // Main's last commit is the one that counts; the ones before it were never meant to stand.
    if (landed > 1) github.cancelRunsBefore(mainSha());
    if (landed === cars.length) train.assertSameTree(t);
    return landed;
  }
  train.dropTrain(t);
  if (step.do === 'drop') {
    log(`train dropped: ${step.why}`);
    return undefined;
  }
  if (step.do === 'halve') {
    start(step.cars);
    return 0;
  }
  const p = ready.find((r) => r.number === step.car.number);
  if (p !== undefined)
    tell(
      p,
      'its own checks passed, but it fails on top of the current main. Run `pnpm merge:prep`, fix it and push.',
      rejectMark(p.head.sha),
    );
  return undefined;
}

/** One round. Returns how many pull requests landed; the caller goes again while some do. */
function round(dryRun: boolean): number {
  const ready = readyPulls(dryRun);
  const t = train.currentTrain();
  const now = untouched(ready);
  const next = t === undefined ? now : now.filter(isRepair);
  if (dryRun) {
    log(`would land now: ${next.map((p) => `#${p.number}`).join(', ') || 'none'}`);
    return 0;
  }
  // Main moves with each landing, so the others are looked at again after it.
  for (const p of next) if (land(p)) return 1;
  if (t !== undefined) {
    const landed = runTrain(t, ready);
    if (landed !== undefined) return landed;
  }
  const waiting = ready.filter(
    (p) => canRide(p) && !github.comments(p.number).some((c) => c.includes(rejectMark(p.head.sha))),
  );
  if (waiting.length > 0) start(waiting.map((p) => ({ number: p.number, sha: p.head.sha })));
  return 0;
}

function main(): void {
  const dryRun = process.argv.includes('--dry-run');
  let landed = 0;
  try {
    for (let n = round(dryRun); n > 0; n = round(dryRun)) landed += n;
  } finally {
    log(`merge queue: ${landed} landed`);
    // Merges made with the workflow's own token do not start push workflows, so start them here.
    // The App's merges start them by themselves.
    if (landed > 0 && inActions && github.mergeToken() === undefined)
      for (const w of ['ci.yml', 'codeql.yml']) github.dispatch(w);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
