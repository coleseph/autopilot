/**
 * A merge train of pull requests that conflict only in generated files (T-887). Each one with a migration
 * appends to the same journal and rebuilds the same snapshot, so two of them never merge on their own,
 * and a train could take one at a time. Here each is prepared (`merge:prep`) for main as it will be once
 * the ones ahead of it have landed. The train then tests all of them, and the queue gives each branch
 * its tested files when its turn comes (follow.ts).
 *
 *   stack.ts build <main> <number:commit,...> <directory>     in a checkout that may run their code
 *   stack.ts publish <main> <number:commit,...> <directory>   with the App's token, main's code only
 *
 * .github/workflows/merge-train.yml runs both. `publish` trusts nothing that `build` made: it reads the
 * commits as data, and `fits` compares each change with the pull request it stands for.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { sameWork } from './carry.ts';
import { gatesLast, openGates } from './clash.ts';
import { git } from './diff.ts';
import * as github from './github.ts';
import { ONTO } from './prep.ts';
import * as train from './train.ts';

export const STACK_WORKFLOW = 'merge-train.yml';
const BUNDLE = 'train.bundle';
const WORK = 'merge-prep-work';
const FETCHED = 'refs/merge-prep/train';

export const carList = (cars: readonly train.Car[]): string =>
  cars
    .slice(0, train.MAX_CARS)
    .map((c) => `${c.number}:${c.sha}`)
    .join(',');

/** A short name for the list. The run carries it in its title, the only input GitHub tells back. */
export const listId = (cars: readonly train.Car[]): string =>
  createHash('sha256').update(carList(cars)).digest('hex').slice(0, 12);

/** What the workflow is started with. */
export const stackInputs = (main: string, cars: readonly train.Car[]): Record<string, string> => ({
  main,
  cars: carList(cars),
  list: listId(cars),
});

/** How often the same list is stacked on one main, and how often any. */
const SAME_LIST = 2;
const ANY_LIST = 8;

/**
 * Whether to stack `cars` again on a main that has these runs. The same list gets two tries, in case the
 * job itself breaks. A list with a new commit in it is a new one: a push drops the train it was on, and the
 * others should not pay for that. The limit for all of them ends it when the pushes do not.
 */
export const mayStack = (
  runs: readonly { readonly display_title: string }[],
  cars: readonly train.Car[],
): boolean =>
  runs.length < ANY_LIST &&
  runs.filter((r) => r.display_title.endsWith(` ${listId(cars)}`)).length < SAME_LIST;

const Sha = z.string().regex(/^[0-9a-f]{40}$/u);
export const readCarList = (text: string): train.Car[] =>
  text.split(',').map((entry) => {
    const [number, sha] = entry.split(':');
    return { number: z.coerce.number().int().positive().parse(number), sha: Sha.parse(sha) };
  });

/** The files of `sha` prepared for `onto`, or undefined when that needs a decision. */
function prepared(onto: string, sha: string): string | undefined {
  git(['checkout', '-q', '-f', '-B', WORK, sha]);
  const script = fileURLToPath(new URL('prep.ts', import.meta.url));
  const run = spawnSync(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', script],
    // Its output goes to the log, and `onto` says what to prepare for.
    { stdio: 'inherit', env: { ...process.env, [ONTO]: onto } },
  );
  const made = run.status === 0 ? train.treeOf('HEAD') : undefined;
  git(['reset', '-q', '--hard']);
  return made;
}

/** Budgets that each pull request can keep alone and two can break together. */
const BUDGETS = [
  { script: 'tools/ci/unused-exports.ts', what: 'the unused exports are' },
  { script: 'tools/ci/lint-size.ts', what: 'the long files and functions are' },
] as const;

/** Whether the tree at `ref` passes one of its own budget checks. */
function within(script: string, ref: string): boolean {
  git(['checkout', '-q', '-f', '--detach', ref]);
  // A tree without the check has nothing to fail.
  if (!existsSync(script)) return true;
  const run = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', script], {
    encoding: 'utf8',
  });
  if (run.status !== 0) console.log(run.stderr.trim());
  return run.status === 0;
}

/**
 * Why `now` fails although the train without its last car passes, or undefined. It is cheap to see
 * here, and costs a train a full round otherwise (clash.ts).
 */
function clash(main: string, before: string, now: string): string | undefined {
  const known = new Set(openGates(main, before, before));
  const open = openGates(main, now, now).filter((g) => !known.has(g));
  if (open.length > 0) return `a gate is not pinned with the ones ahead of it: ${open.join(', ')}`;
  const over = BUDGETS.find((b) => !within(b.script, now) && within(b.script, before));
  return over && `${over.what} over the budget with the ones ahead of it`;
}

/** The train's last commit. The cars that do not fit are left off. */
export function stack(main: string, cars: readonly train.Car[]): string {
  // `landed` is main as the squash merges will make it, `head` is the train, and both hold the same files.
  let landed = main;
  let head = main;
  for (const c of gatesLast(cars, main)) {
    const tree = train.treeWith(landed, c.sha) ?? prepared(landed, c.sha);
    const next = tree === undefined ? undefined : train.commitTree(tree, [landed], 'rehearsal');
    if (
      tree === undefined ||
      next === undefined ||
      !sameWork({ base: main, head: c.sha }, { base: landed, head: next })
    ) {
      console.log(`#${c.number} stays off: it conflicts with one ahead of it`);
      continue;
    }
    // The first one always goes, so that there is a train.
    const why = landed === main ? undefined : clash(main, landed, next);
    if (why !== undefined) {
      console.log(`#${c.number} stays off: ${why}`);
      continue;
    }
    head = train.commitTree(tree, [head, c.sha], train.carMessage(c));
    landed = next;
    console.log(`#${c.number} is on the train`);
  }
  return head;
}

function build(main: string, cars: readonly train.Car[], dir: string): void {
  const head = stack(main, cars);
  if (head === main) return;
  git(['branch', '-f', train.TRAIN, head]);
  git([
    ...['bundle', 'create', `${dir}/${BUNDLE}`, train.TRAIN, `^${main}`],
    ...cars.map((c) => `^${c.sha}`),
  ]);
}

export function publish(main: string, cars: readonly train.Car[], dir: string): string {
  if (!existsSync(`${dir}/${BUNDLE}`)) return 'no train was built';
  if (git(['rev-parse', 'origin/main']).trim() !== main) return 'main moved in the meantime';
  if (git(['ls-remote', 'origin', `refs/heads/${train.TRAIN}`]).trim() !== '')
    return 'there is a train already';
  git(['fetch', '-q', 'origin', ...cars.map((c) => c.sha)]);
  git(['fetch', '-q', `${dir}/${BUNDLE}`, `+refs/heads/${train.TRAIN}:${FETCHED}`]);
  const t = train.trainAt(FETCHED);
  if (t.stray !== undefined || t.base !== main || t.cars.length === 0)
    throw new Error(`the train holds something else: ${t.stray ?? t.base}`);
  const asked = new Set(cars.map((c) => carList([c])));
  if (!t.cars.every((c) => asked.has(carList([c]))) || !train.fits(t))
    throw new Error('the train changes something that its pull requests do not');
  github.push(FETCHED, train.TRAIN);
  // The queue starts its tests, and is not woken by a push.
  github.dispatch('merge-queue.yml');
  return `train: ${t.cars.map((c) => `#${c.number}`).join(', ')}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, main, list, dir] = z
    .tuple([z.enum(['build', 'publish']), Sha, z.string(), z.string()])
    .parse(process.argv.slice(2));
  const cars = readCarList(list);
  if (what === 'build') build(main, cars, dir);
  else console.log(publish(main, cars, dir));
}
