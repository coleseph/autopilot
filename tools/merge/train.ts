/**
 * The merge train (T-809). Two pull requests that can affect each other must be tested together. One
 * at a time, every landing sends all the others back through a full `ci` run. So the queue merges
 * everything that is ready onto the branch `merge-train`, tests that once, and lands them all.
 *
 * The branch is the only state: main's commit, then one merge per pull request, named in its message.
 * GitHub makes the merges (POST /merges), so nothing is pushed from here and no code is run. When two of
 * them both changed a generated file, such as the migration journal, stack.ts makes the merges instead.
 */
import { sameWork } from './carry.ts';
import { git } from './diff.ts';
import * as github from './github.ts';

export const TRAIN = 'merge-train';
/** Where a clone holds the train. */
export const TRAIN_REF = `refs/remotes/origin/${TRAIN}`;
/** A longer train is more likely to fail, and a failure costs a run. */
export const MAX_CARS = 10;
/** The workflows that test the train. Each pull request has already passed its own checks. */
const TESTS = ['ci.yml', 'codeql.yml'] as const;

export interface Car {
  readonly number: number;
  readonly sha: string;
}
/** A car whose own test files failed on the train (own-test.ts). */
export interface SetAside extends Car {
  readonly tests: readonly string[];
}
export interface Train {
  readonly head: string;
  readonly base: string;
  readonly cars: readonly Car[];
  /** How many of them main holds already. Undefined when main holds anything else. */
  readonly landed?: number;
  /** The branch holds something the queue did not put there. */
  readonly stray?: string;
}

export const carMessage = (c: Car): string => `merge-train: #${c.number} at ${c.sha}`;

/**
 * The cars on the branch, oldest first, from lines of `<parents>, a tab, <subject>`. A commit counts only
 * when it is a merge of the very commit it names; the first other one is returned as `stray`.
 */
export function readCars(lines: readonly string[]): { cars: Car[]; stray?: string } {
  const cars: Car[] = [];
  for (const line of lines) {
    const m = /^[0-9a-f]{40} ([0-9a-f]{40})\tmerge-train: #(\d+) at \1$/u.exec(line);
    if (m === null) return { cars: [], stray: line };
    cars.push({ number: Number(m[2]), sha: m[1] ?? '' });
  }
  return { cars };
}

/** The train on the remote. A branch that does not read as one has no cars. */
export function currentTrain(): Train | undefined {
  if (git(['ls-remote', 'origin', `refs/heads/${TRAIN}`]).trim() === '') return undefined;
  git(['fetch', '-q', 'origin', `+refs/heads/${TRAIN}:${TRAIN_REF}`]);
  return trainAt(TRAIN_REF);
}

/** The train that ends at `ref`. */
export function trainAt(ref: string): Train {
  // %P lists the parents: main's side first, then the pull request's commit.
  const log = git([
    'log',
    '--first-parent',
    '--reverse',
    '--format=%P%x09%s',
    `origin/main..${ref}`,
  ]);
  const { cars, stray } = readCars(log.split('\n').filter((l) => l !== ''));
  const t = {
    head: git(['rev-parse', ref]).trim(),
    base: git(['rev-parse', `${ref}~${cars.length}`]).trim(),
    cars,
    ...(stray === undefined ? {} : { stray }),
  };
  const landed = landedCars(t);
  return landed === undefined ? t : { ...t, landed };
}

export const treeOf = (ref: string): string => git(['rev-parse', `${ref}^{tree}`]).trim();
/** The train after its first `n` cars. */
export const after = (t: Train, n: number): string =>
  git(['rev-parse', `${t.head}~${t.cars.length - n}`]).trim();

/** Main holds the first cars when it has one commit for each and exactly the files of the train there. */
function landedCars(t: Train): number | undefined {
  try {
    git(['merge-base', '--is-ancestor', t.base, 'origin/main']);
  } catch {
    return undefined;
  }
  const n = Number(git(['rev-list', '--count', '--first-parent', `${t.base}..origin/main`]));
  return n <= t.cars.length && treeOf('origin/main') === treeOf(after(t, n)) ? n : undefined;
}

/** The files main would hold with `sha` on it, or undefined when that conflicts. */
export function treeWith(onto: string, sha: string): string | undefined {
  try {
    return git(['merge-tree', '--write-tree', onto, sha]).split('\n')[0];
  } catch {
    return undefined;
  }
}

/** A commit made here only. */
export const commitTree = (tree: string, parents: readonly string[], message: string): string =>
  git([
    ...['-c', 'user.name=merge-queue', '-c', 'user.email=merge-queue@localhost', 'commit-tree'],
    ...[tree, ...parents.flatMap((p) => ['-p', p]), '-m', message],
  ]).trim();

/**
 * Whether the train changes for each car exactly what its pull request does. A merge that git makes by
 * itself does. One that stack.ts prepared may differ in migration numbers and generated files only.
 */
export const fits = (t: Train): boolean =>
  t.cars.every((c, i) => {
    const [before, now] = [after(t, i), after(t, i + 1)];
    return (
      treeWith(before, c.sha) === treeOf(now) ||
      sameWork({ base: t.base, head: c.sha }, { base: before, head: now })
    );
  });

export type TestResult = 'pending' | 'success' | 'failure' | 'cancelled';

/** One answer for all the test workflows. A failure counts before the others have finished. */
export function combine(results: readonly TestResult[]): TestResult {
  for (const r of ['failure', 'cancelled', 'pending'] as const) if (results.includes(r)) return r;
  return 'success';
}

export type TrainStep =
  | { readonly do: 'wait' }
  | { readonly do: 'land' }
  | { readonly do: 'drop'; readonly why: string }
  /** The combination fails. Try the first half; the rest rides later. */
  | { readonly do: 'halve'; readonly cars: readonly Car[] }
  /** These bring the test that failed (own-test.ts). The others start again without them. */
  | { readonly do: 'set aside'; readonly cars: readonly SetAside[] }
  /** One pull request fails on the current main all by itself. */
  | { readonly do: 'reject'; readonly car: Car };

/**
 * `ready` holds the head commit of every pull request that may still land, by number. `blamed` is asked
 * only when a train of several failed.
 */
export function nextStep(
  train: Train,
  main: string,
  ready: ReadonlyMap<number, string>,
  tests: () => TestResult,
  blamed: () => readonly SetAside[] = () => [],
): TrainStep {
  if (train.stray !== undefined)
    return { do: 'drop', why: `it holds a commit the queue did not make: ${train.stray}` };
  const [first] = train.cars;
  if (first === undefined) return { do: 'drop', why: 'it is empty' };
  if (train.base !== main && train.landed === undefined) return { do: 'drop', why: 'main moved' };
  const gone = train.cars.find((c) => ready.get(c.number) !== c.sha);
  if (gone !== undefined)
    return { do: 'drop', why: `#${gone.number} changed or is no longer ready` };
  const result = tests();
  if (result === 'pending') return { do: 'wait' };
  if (result === 'success') return { do: 'land' };
  if (result === 'cancelled') return { do: 'drop', why: 'its tests were cancelled' };
  if (train.cars.length === 1) return { do: 'reject', car: first };
  const cars = blamed();
  if (cars.length > 0) return { do: 'set aside', cars };
  return { do: 'halve', cars: train.cars.slice(0, Math.ceil(train.cars.length / 2)) };
}

/** How the newest run of a workflow on a commit stands. Undefined when there is none. */
export function resultOf(workflow: string, sha: string): TestResult | undefined {
  const run = github.runOf(workflow, sha);
  if (run === undefined) return undefined;
  if (run.status !== 'completed') return 'pending';
  if (run.conclusion === 'success' || run.conclusion === 'cancelled') return run.conclusion;
  return 'failure';
}

/**
 * The run whose failed jobs deserve one more try: the cause is often a download that failed. Without
 * it a pull request waits for a push, and a train is split, which costs everything on it a full round.
 */
export function failedOnce(workflow: string, sha: string): number | undefined {
  if (resultOf(workflow, sha) !== 'failure') return undefined;
  const run = github.runOf(workflow, sha);
  return run?.run_attempt === 1 ? run.id : undefined;
}

/** Jobs that read the code only, so a second run says the same, and waiting for the slow ones tells nothing new. */
const READS_ONLY = ['typecheck', 'lint'];

/**
 * Whether one of them found something wrong. Its own step has to be the one that failed: a download in
 * the steps before it may still work the next time.
 */
export const foundWrong = (jobs: readonly Pick<github.Job, 'name' | 'steps'>[]): boolean =>
  jobs.some(
    (j) =>
      READS_ONLY.includes(j.name) &&
      j.steps.some((s) => s.conclusion === 'failure' && /^Run (pnpm|python3) /u.test(s.name)),
  );

/** `foundWrong` for the run of `ci` on a commit, finished or not. */
function isBroken(sha: string): boolean {
  const run = github.runOf('ci.yml', sha);
  return run !== undefined && run.conclusion !== 'success' && foundWrong(github.jobsOf(run.id));
}

/** Starts the tests that have not started, or failed only once, and says how they stand. */
export function testTrain(sha: string): TestResult {
  if (isBroken(sha)) return 'failure';
  return combine(
    TESTS.map((w) => {
      const again = failedOnce(w, sha);
      if (again !== undefined) {
        github.rerun(again);
        return 'pending';
      }
      const result = resultOf(w, sha);
      if (result === undefined) github.dispatch(w, TRAIN);
      return result ?? 'pending';
    }),
  );
}

/** Whether its tests passed, without starting any. */
export const passed = (t: Train): boolean => TESTS.every((w) => resultOf(w, t.head) === 'success');

/** Deletes the branch and stops the runs that still test it. */
export function dropTrain(train: Train): void {
  for (const w of TESTS) {
    const run = github.runOf(w, train.head);
    if (run !== undefined && run.status !== 'completed') github.cancelRun(run.id);
  }
  github.deleteBranch(TRAIN);
}

/**
 * Main after `sha` lands on `onto` as one commit, made here only. Undefined when that conflicts. A pull
 * request that holds another one's commits merges cleanly on the train, which keeps history, but not on
 * main, which has the other as a single new commit. Then only a part of the train would land.
 */
function landedOn(onto: string, sha: string): string | undefined {
  const tree = treeWith(onto, sha);
  return tree === undefined ? undefined : commitTree(tree, [onto], 'rehearsal');
}

/** Whether they all land one after the other as they are. */
export function landTogether(cars: readonly Car[], main: string): boolean {
  let on: string | undefined = main;
  for (const c of cars.slice(0, MAX_CARS)) on = on === undefined ? on : landedOn(on, c.sha);
  return on !== undefined;
}

/** Puts `cars` on a new train and starts its tests. Returns those that fit together. */
export function buildTrain(cars: readonly Car[], main: string, log: (l: string) => void): Car[] {
  github.createBranch(TRAIN, main);
  const on: Car[] = [];
  let head = main;
  let landed = main;
  for (const c of cars.slice(0, MAX_CARS)) {
    const after = landedOn(landed, c.sha);
    const merged = after === undefined ? undefined : github.mergeInto(TRAIN, c.sha, carMessage(c));
    if (after === undefined || merged === undefined)
      log(`#${c.number} wait: conflicts with one ahead of it in the train`);
    else {
      on.push(c);
      head = merged;
      landed = after;
    }
  }
  if (on.length === 0) github.deleteBranch(TRAIN);
  else testTrain(head);
  return on;
}

/** Leaves only the first `n` cars on the train and tests those. */
export function shorten(t: Train, n: number): void {
  const head = after(t, n);
  dropTrain(t);
  github.createBranch(TRAIN, head);
  testTrain(head);
}

/** Fails when main does not hold exactly what the train had after its first `n` cars. */
export function assertSameTree(t: Train, n: number): void {
  if (treeOf('origin/main') !== treeOf(after(t, n)))
    throw new Error(`main differs from what ${TRAIN} tested; watch the ci run on main`);
}
