/**
 * Whether a head is the queue's own hand-over (T-887). When a train passed, a car that does not merge
 * by itself gets main with exactly the files the train had there (follow.ts). The train's `ci` run, which passed, checked
 * the types and the lint rules of all of it. Checking them again for every car took most of the 12 to 20
 * minutes between two landings, and nothing else lands meanwhile.
 *
 *   node tools/merge/handed-over.ts --base <main> --head <sha>
 *
 * prints handed=true only when all of this holds, and handed=false on any doubt:
 *   - the head is one commit: the car as it is on the train, merged with main as it is now;
 *   - main holds the cars before it, with the train's files, and this is the next one;
 *   - its files are the train's files at that place;
 *   - the train's newest `ci` and `CodeQL` runs passed;
 *   - no car behind it makes a gate more lenient (`relaxes` in test-lock.ts), so the run that passed was not more lenient than one here would be.
 *
 * What it leaves open: the train checked its last state, not the ones in between. Between two landings
 * main may lack something that a car further back brings. The tests already have that gap. It closes when
 * the train has landed, and `ci` runs on main when the train stops halfway (queue.ts).
 * .github/workflows/ci.yml runs main's copy, with main's packages (tools/ci/light.sh).
 */
import { fileURLToPath } from 'node:url';
import { fileAt, git } from './diff.ts';
import { relaxes } from './test-lock.ts';
import { after, passed, TRAIN_REF, trainAt, treeOf } from './train.ts';

function isHandedOver(base: string, head: string): boolean {
  const [car, main, ...more] = git(['log', '-1', '--format=%P', head]).trim().split(' ');
  if (main !== base || more.length > 0) return false;
  // The train reads main from the remote's branch: if that moved on, this is not the next car any more.
  if (git(['rev-parse', 'origin/main']).trim() !== base) return false;
  const train = trainAt(TRAIN_REF);
  if (train.landed === undefined) return false;
  if (train.cars[train.landed]?.sha !== car) return false;
  const here = after(train, train.landed + 1);
  if (treeOf(head) !== treeOf(here)) return false;
  const behind = git(['diff', '--name-only', '--no-renames', '-z', here, train.head]).split('\0');
  const relaxed = behind.some(
    (p) => p !== '' && relaxes(p, fileAt(here, p), fileAt(train.head, p)),
  );
  return !relaxed && passed(train);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name: string): string => process.argv[process.argv.indexOf(`--${name}`) + 1] ?? '';
  let handed = false;
  try {
    handed = isHandedOver(arg('base'), arg('head'));
  } catch (e) {
    console.error(e);
  }
  console.log(`handed=${String(handed)}`);
}
