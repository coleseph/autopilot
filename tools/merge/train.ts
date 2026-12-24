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
}

export const carMessage = (c: Car): string => `merge-train: #${c.number} at ${c.sha}`;

/** The cars named by the branch's own commits, oldest first. Undefined when a commit is not one. */
export function readCars(subjects: readonly string[]): Car[] | undefined {
  const cars: Car[] = [];
  for (const s of subjects) {
    const m = /^merge-train: #(\d+) at ([0-9a-f]{40})$/u.exec(s);
    if (m === null) return undefined;
    cars.push({ number: Number(m[1]), sha: m[2] ?? '' });
  }
  return cars;
}

/** The train on the remote. A branch that does not read as one has no cars. */
export function currentTrain(): Train | undefined {
  if (git(['ls-remote', 'origin', `refs/heads/${TRAIN}`]).trim() === '') return undefined;
  git(['fetch', '-q', 'origin', `+refs/heads/${TRAIN}:${REF}`]);
  const log = git(['log', '--first-parent', '--reverse', '--format=%s', `origin/main..${REF}`]);
  const cars = readCars(log.split('\n').filter((l) => l !== '')) ?? [];
  return {
    head: git(['rev-parse', REF]).trim(),
    base: git(['rev-parse', `${REF}~${cars.length}`]).trim(),
    cars,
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

/** Starts the tests that have not started and says how they stand. */
export function testTrain(sha: string): TestResult {
  return combine(
    TESTS.map((w) => {
      const run = github.runOf(w, sha);
      if (run === undefined) {
        github.dispatch(w, TRAIN);
        return 'pending';
      }
      if (run.status !== 'completed') return 'pending';
      if (run.conclusion === 'success' || run.conclusion === 'cancelled') return run.conclusion;
      return 'failure';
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

/** Puts `cars` on a new train and starts its tests. Returns those that fit together. */
export function buildTrain(cars: readonly Car[], main: string, log: (l: string) => void): Car[] {
  github.createBranch(TRAIN, main);
  const on: Car[] = [];
  let head = main;
  for (const c of cars.slice(0, MAX_CARS)) {
    const merged = github.mergeInto(TRAIN, c.sha, carMessage(c));
    if (merged === undefined) log(`#${c.number} wait: conflicts with one ahead of it in the train`);
    else {
      on.push(c);
      head = merged;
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
