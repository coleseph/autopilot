/**
 * The merge train (T-809). Two pull requests that can affect each other must be tested together. One
 * at a time, every landing sends all the others back through a full `ci` run. So the queue merges
 * everything that is ready onto the branch `merge-train`, tests that once, and lands them all.
 *
 * The branch is the only state: main's commit, then one merge per pull request, named in its message.
 * GitHub makes the merges (POST /merges), so nothing is pushed from here and no code is run.
 */
import { z } from 'zod';
import { git } from './diff.ts';
import * as github from './github.ts';

export const TRAIN = 'merge-train';
const REF = `refs/remotes/origin/${TRAIN}`;
/** A longer train is more likely to fail, and a failure costs a run. */
export const MAX_CARS = 10;
/** The workflows that test the train. Each pull request has already passed its own checks. */
const TESTS = ['ci.yml', 'codeql.yml'] as const;

export interface Car {
  readonly number: number;
  readonly sha: string;
}
export interface Train {
  readonly head: string;
  readonly base: string;
  readonly cars: readonly Car[];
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
  git(['fetch', '-q', 'origin', `+refs/heads/${TRAIN}:${REF}`]);
  // %P lists the parents: main's side first, then the pull request's commit.
  const log = git([
    'log',
    '--first-parent',
    '--reverse',
    '--format=%P%x09%s',
    `origin/main..${REF}`,
  ]);
  const { cars, stray } = readCars(log.split('\n').filter((l) => l !== ''));
  return {
    head: git(['rev-parse', REF]).trim(),
    base: git(['rev-parse', `${REF}~${cars.length}`]).trim(),
    cars,
    ...(stray === undefined ? {} : { stray }),
  };
}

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
  /** One pull request fails on the current main all by itself. */
  | { readonly do: 'reject'; readonly car: Car };

/** `ready` holds the head commit of every pull request that may still land, by number. */
export function nextStep(
  train: Train,
  main: string,
  ready: ReadonlyMap<number, string>,
  tests: () => TestResult,
): TrainStep {
  if (train.stray !== undefined)
    return { do: 'drop', why: `it holds a commit the queue did not make: ${train.stray}` };
  const [first] = train.cars;
  if (first === undefined) return { do: 'drop', why: 'it is empty' };
  if (train.base !== main) return { do: 'drop', why: 'main moved' };
  const gone = train.cars.find((c) => ready.get(c.number) !== c.sha);
  if (gone !== undefined)
    return { do: 'drop', why: `#${gone.number} changed or is no longer ready` };
  const result = tests();
  if (result === 'pending') return { do: 'wait' };
  if (result === 'success') return { do: 'land' };
  if (result === 'cancelled') return { do: 'drop', why: 'its tests were cancelled' };
  if (train.cars.length === 1) return { do: 'reject', car: first };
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

/** Starts the tests that have not started, or failed only once, and says how they stand. */
export function testTrain(sha: string): TestResult {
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
  try {
    const tree = git(['merge-tree', '--write-tree', onto, sha]).split('\n')[0] ?? '';
    const who = ['-c', 'user.name=merge-queue', '-c', 'user.email=merge-queue@localhost'];
    return git([...who, 'commit-tree', tree, '-p', onto, '-m', 'rehearsal']).trim();
  } catch {
    return undefined;
  }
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

/** Fails when main does not hold exactly what the train tested. */
export function assertSameTree(train: Train): void {
  const tree = (ref: string): string =>
    z.string().parse(git(['rev-parse', `${ref}^{tree}`]).trim());
  if (tree('origin/main') !== tree(train.head))
    throw new Error(`main differs from what ${TRAIN} tested; watch the ci run on main`);
}
