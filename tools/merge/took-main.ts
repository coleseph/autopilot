/**
 * Pushes that only took main (T-887). `pnpm merge:prep` gives a branch a new head whenever it takes main.
 * The change is the same, so the reviewers' verdicts carry to it (carry.ts). The tests may carry as well,
 * on one condition: such a head lands only on the merge train, which runs every test on the exact files
 * that go to main. The queue holds it to that (`rides` in slow.ts), from what its `ci` run really ran.
 *
 *   node tools/merge/took-main.ts --base <sha> --head <sha>
 *
 * prints light=true when `ci-ok` passed on an earlier head with the same change, and light=false on any
 * doubt. .github/workflows/ci.yml runs main's copy of it, with main's packages (tools/ci/light.sh).
 */
import { fileURLToPath } from 'node:url';
import { isRenumberOnly } from './carry.ts';
import { git } from './diff.ts';
import { checkResult } from './github.ts';

/** The heads that the branch had each time before it took main, newest first. */
function headsBeforeMain(base: string, head: string, cwd?: string): string[] {
  return git(['log', '--first-parent', '--merges', '--format=%P', `${base}..${head}`], cwd)
    .split('\n')
    .flatMap((parents) => parents.split(' ')[0] ?? [])
    .filter((sha) => sha !== '');
}

/** The newest earlier head whose change is the same as `head`'s, and that `also` holds for. */
export function sameChangeBefore(
  base: string,
  head: string,
  also: (sha: string) => boolean = () => true,
  cwd?: string,
): string | undefined {
  return headsBeforeMain(base, head, cwd).find(
    (sha) => isRenumberOnly(base, sha, head, cwd) && also(sha),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (name: string): string => process.argv[process.argv.indexOf(`--${name}`) + 1] ?? '';
  let from: string | undefined;
  try {
    from = sameChangeBefore(
      arg('base'),
      arg('head'),
      (sha) => checkResult(sha, 'ci-ok') === 'success',
    );
  } catch (e) {
    console.error(e);
  }
  if (from !== undefined) console.error(`the same change passed ci-ok at ${from}`);
  console.log(`light=${String(from !== undefined)}`);
}
