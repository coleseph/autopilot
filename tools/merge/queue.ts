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
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isRenumberOnly } from './carry.ts';
import { openGates, openGatesText } from './clash.ts';
import { fileAt, git } from './diff.ts';
import * as github from './github.ts';
import { overlap, workspaceDeps } from './overlap.ts';
import { JOURNAL } from './prep.ts';
import { prepStopped } from './publish.ts';
import { extendsMain, Journal } from './renumber.ts';
import { approvalFor, reviewsFor, testChangesReason, type Approval } from './review.ts';
import { lockBetween } from './test-lock.ts';
import { changedBy, names, rides, slowTests, startSlowTests, type SlowTests } from './slow.ts';
import { handover, nextCar, turnOf, type Standing } from './follow.ts';
import { mayStack, STACK_WORKFLOW, stackInputs } from './stack.ts';
import * as train from './train.ts';

export { overlap, workspaceDeps };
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
  /** Gates on main that a database function of this one does not pin, as `function: gate`. */
  readonly openGates?: readonly string[];
  /** The tests of slow.yml on this commit. Absent when they are not its own to run (see slowTests). */
  readonly slow?: SlowTests;
  /** This commit already failed on its own on top of main. */
  readonly rejected: boolean;
}

export type Decision =
  /** Ready: it lands now, or in a train when main moved under it. */
  | { readonly do: 'merge' }
  /** `checks`: only because its own checks have not finished. */
  | { readonly do: 'wait'; readonly why: string; readonly checks?: true }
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
  if (f.openGates !== undefined && f.openGates.length > 0)
    return { do: 'tell', why: openGatesText(f.openGates) };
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
      return { do: 'wait', why: `${name} is ${result}`, checks: true };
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

const rejectMark = (sha: string): string => `<!-- merge-queue rejected ${sha} -->`;

/** `onTrain`: a train that passed holds it, so its slow tests are done. */
function factsOf(p: github.Pull, mainResult: string, onTrain: boolean): Facts {
  const { sha } = p.head;
  const lock = lockBetween('origin/main', sha);
  const held = lock.held.length > 0;
  const comments = github.comments(p.number);
  const slow = onTrain ? undefined : slowTests(sha);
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
    openGates: openGates(git(['merge-base', 'origin/main', sha]).trim(), sha, 'origin/main'),
    ...(slow === undefined || slow === 'docs' || slow === 'train' ? {} : { slow }),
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

interface Queued {
  readonly pull: github.Pull;
  readonly decision: Decision;
}

/**
 * Every queued pull request and what it needs, in order. While a train is landing (`coming`), its own cars
 * get main from it, and the others wait with their conflicts, since each landing brings a new one.
 */
function queued(dryRun: boolean, coming: readonly train.Car[]): Queued[] {
  const pulls = github.openPulls().filter((p) => github.fromThisRepo(p));
  const joined = inActions && !dryRun ? enqueueApproved(pulls) : [];
  const queue = [...pulls.filter((p) => p.labels.includes(QUEUE_LABEL)), ...joined].sort(
    (a, b) => Number(isRepair(b)) - Number(isRepair(a)) || a.number - b.number,
  );
  if (queue.length > 0) git(['fetch', '-q', 'origin', ...queue.map((p) => p.head.sha)]);
  const mainResult = github.mainResult();
  return queue.map((p) => {
    const riding = coming.some((c) => c.number === p.number);
    const d = decide(factsOf(p, mainResult, riding));
    // Main moves with every landing, so a branch prepared now would conflict again with the next one.
    const held = coming.length > 0 && d.do === 'prep';
    log(`#${p.number} ${sayOf(d, held && !riding)}`);
    if (!dryRun && !(riding && d.do !== 'rerun') && !held) act(p, d);
    return { pull: p, decision: d };
  });
}

/** The log's words for a decision; `held` when the train that is landing comes first. */
export function sayOf(d: Decision, held: boolean): string {
  if (d.do === 'merge') return 'ready';
  if (held) return `wait: ${d.why}, and main is taken in once the train has landed`;
  return `${d.do}: ${d.why}`;
}

function act(p: github.Pull, d: Decision): void {
  if (d.do === 'tell') tell(p, d.why);
  if (d.do === 'slow') startSlowTests(p);
  if (d.do === 'prep') github.dispatch('merge-prep.yml', 'main', { pull: String(p.number) });
  if (d.do !== 'rerun') return;
  const approval = github.verdicts(p.number).findLast((v) => v.by === 'watchdog' && v.testChanges);
  if (!github.rerunFailed(p.head.sha, 'test-lock', approval?.at))
    tell(p, 'the test lock still fails after three re-runs. Read its log.');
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

const isRunning = (r: github.Run): boolean => r.status !== 'completed';

/** The runs of stack.ts for main as it is now. */
const stackRuns = (): github.Run[] =>
  inActions && github.mergeToken() !== undefined ? github.runsOn(STACK_WORKFLOW, mainSha()) : [];

/**
 * Pull requests that conflict only in generated files need their own code run to go on one train, so a
 * job without a token stacks them. After `mayStack` says no, the train takes what fits.
 */
function start(ready: readonly train.Car[]): void {
  if (
    inActions &&
    github.mergeToken() !== undefined &&
    !train.landTogether(ready, mainSha()) &&
    mayStack(stackRuns(), ready)
  ) {
    log(`train: stacking ${ready.map((c) => `#${c.number}`).join(', ')}`);
    github.dispatch(STACK_WORKFLOW, 'main', stackInputs(mainSha(), ready));
    return;
  }
  const on = train.buildTrain(ready, mainSha(), log);
  log(`train: testing ${on.map((c) => `#${c.number}`).join(', ') || 'nothing'}`);
}

const standingOf = (d: Decision): Standing => {
  if (d.do === 'merge') return 'ready';
  return d.do === 'rerun' || (d.do === 'wait' && d.checks === true) ? 'checks' : 'no';
};

/**
 * Lands the cars of a train that passed, from the first that main does not hold, until one has to wait.
 * Returns how many landed, or undefined when the rest cannot follow and the track is free.
 */
function follow(t: train.Train, queue: readonly Queued[]): number | undefined {
  let n = t.landed ?? 0;
  const from = n;
  const stop = (why: string): number | undefined => {
    log(`train dropped: ${why}`);
    train.dropTrain(t);
    // Main now holds a part of the train, which was not tested by itself.
    if (n > 0 && n < t.cars.length) github.dispatch('ci.yml');
    return n > from ? n - from : undefined;
  };
  for (const car of t.cars.slice(from)) {
    const q = queue.find((x) => x.pull.number === car.number);
    if (q === undefined) return stop(`#${car.number} left the queue`);
    const files = train.treeOf(train.after(t, n + 1));
    const next = nextCar(
      turnOf(car, q.pull.head.sha, mainSha(), files),
      standingOf(q.decision),
      car.number,
    );
    if (next.do === 'stop') return stop(next.why);
    if (next.do !== 'land') {
      if (next.do === 'hand over') {
        github.push(handover(car, mainSha(), files), q.pull.head.ref);
        log(`#${car.number} takes main with the files the train tested`);
      }
      // Main's last commit is the one that counts; the ones before it were never meant to stand.
      if (n > 0) github.cancelRunsBefore();
      return n - from;
    }
    if (!land(q.pull)) return stop(`#${car.number} did not land`);
    n += 1;
    git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
    train.assertSameTree(t, n);
  }
  train.dropTrain(t);
  if (n - from > 1) github.cancelRunsBefore(mainSha());
  return n > from ? n - from : undefined;
}

/** Moves the running train along. Returns how many landed, or undefined when the track is free. */
function runTrain(
  t: train.Train,
  queue: readonly Queued[],
  ready: readonly github.Pull[],
): number | undefined {
  const names = t.cars.map((c) => `#${c.number}`).join(', ');
  if ((t.landed ?? 0) > 0) {
    log(`train ${names}: ${String(t.landed)} landed, the rest follows`);
    if (train.passed(t) && train.fits(t)) return follow(t, queue);
    log('train dropped: it did not pass');
    train.dropTrain(t);
    github.dispatch('ci.yml');
    return undefined;
  }
  const heads = new Map(ready.map((p) => [p.number, p.head.sha]));
  const step = train.nextStep(t, mainSha(), heads, () => train.testTrain(t.head));
  log(`train ${names}: ${step.do}`);
  if (step.do === 'wait') return 0;
  if (step.do === 'land' && !ready.filter((p) => carries(t, p)).every(canRide)) {
    log('train: it changes workflow files, so land it with `pnpm merge:next` from a session');
    return 0;
  }
  if (step.do === 'land') {
    if (train.fits(t)) return follow(t, queue);
    log('train dropped: it changes something that its pull requests do not');
    train.dropTrain(t);
    return undefined;
  }
  if (step.do === 'halve') {
    train.shorten(t, step.cars.length);
    log(`train: testing ${step.cars.map((c) => `#${c.number}`).join(', ')}`);
    return 0;
  }
  train.dropTrain(t);
  if (step.do === 'drop') {
    log(`train dropped: ${step.why}`);
    return undefined;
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
  git(['fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main']);
  const t = train.currentTrain();
  const queue = queued(dryRun, (t?.landed ?? 0) > 0 ? (t?.cars.slice(t.landed) ?? []) : []);
  const ready = queue.filter((q) => q.decision.do === 'merge').map((q) => q.pull);
  // A landing would throw away the train that is being put together.
  const stacking = t === undefined && stackRuns().some(isRunning);
  const now = untouched(ready);
  const next = t === undefined && !stacking ? now : now.filter(isRepair);
  if (dryRun) {
    log(`would land now: ${next.map((p) => `#${p.number}`).join(', ') || 'none'}`);
    return 0;
  }
  // Main moves with each landing, so the others are looked at again after it.
  for (const p of next) if (land(p)) return 1;
  if (t !== undefined) {
    const landed = runTrain(t, queue, ready);
    if (landed !== undefined) return landed;
  }
  if (stacking) {
    log('train: being stacked (merge-train.yml)');
    return 0;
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
