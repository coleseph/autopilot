/**
 * Who a failed train waits for (T-887). Halving finds the pull request that fails alone, but it leaves it
 * on the first half and lets it back on the next train, so one of them failed three trains in a row.
 * A failed test that only one pull request brings is an answer at once: main has no such test, so
 * the others cannot fail on it without that one. Whatever broke it, the train goes on faster without it.
 *
 * A test that main has too says nothing about who broke it. Then the train is halved as before.
 */
import { fileAt } from './diff.ts';
import * as github from './github.ts';
import { changedBy } from './slow.ts';
import * as train from './train.ts';

type Car = train.Car;
type SetAside = train.SetAside;
type Train = train.Train;

const isTest = (path: string): boolean => /\.test\.tsx?$/u.test(path);

/**
 * The cars that bring a failed test of their own. `onMain` says whether main has the file, `filesOf` what
 * a car changes. A test that two cars bring, such as one branch built on the other, blames neither.
 */
export function bringFailed(
  cars: readonly Car[],
  failed: readonly string[],
  onMain: (path: string) => boolean,
  filesOf: (car: Car) => readonly string[],
): SetAside[] {
  const fresh = [...new Set(failed)].filter((f) => isTest(f) && !onMain(f)).sort();
  if (fresh.length === 0) return [];
  const files = cars.map((car) => ({ car, has: new Set(filesOf(car)) }));
  const brought = fresh.filter((f) => files.filter(({ has }) => has.has(f)).length === 1);
  return files
    .map(({ car, has }) => ({ ...car, tests: brought.filter((f) => has.has(f)) }))
    .filter((c) => c.tests.length > 0);
}

/** `bringFailed` for the `ci` run of a train that failed. */
export function setAside(t: Train): SetAside[] {
  const run = github.runOf('ci.yml', t.head);
  if (run === undefined || train.resultOf('ci.yml', t.head) !== 'failure') return [];
  return bringFailed(
    t.cars,
    github.failedFiles(run.id),
    (path) => fileAt(t.base, path) !== undefined,
    (car) => changedBy(car.sha),
  );
}

/** What the train does next. Its tests are started, or run once more, where that is due. */
export const nextStepOf = (
  t: Train,
  main: string,
  ready: ReadonlyMap<number, string>,
): train.TrainStep =>
  train.nextStep(
    t,
    main,
    ready,
    () => train.testTrain(t.head),
    () => setAside(t),
  );

const ALONE =
  'its own checks passed, but it fails on top of the current main. Run `pnpm merge:prep`, fix it and push.';

const ownTestText = (c: SetAside, t: Train): string => {
  const others = t.cars.filter((o) => o.number !== c.number).map((o) => `#${String(o.number)}`);
  return (
    `its own test failed on the merge train: ${c.tests.map((f) => `\`${f}\``).join(', ')}. ` +
    `The train held ${others.join(', ')} too, and goes on without this one, which rides again once ` +
    'you push. The cause is often something that landed since: run `pnpm merge:prep`, fix it and push.'
  );
};

/** The cars that wait for a push from here on, with what the queue writes on each. */
export function rejections(
  step: Extract<train.TrainStep, { do: 'reject' | 'set aside' }>,
  t: Train,
): { readonly car: Car; readonly why: string }[] {
  if (step.do === 'reject') return [{ car: step.car, why: ALONE }];
  return step.cars.map((car) => ({ car, why: ownTestText(car, t) }));
}
