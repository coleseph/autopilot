/**
 * Which tests a queued pull request still needs, and which a train runs for it (T-809, T-887).
 */
import { git } from './diff.ts';
import * as github from './github.ts';
import { sameChangeBefore } from './took-main.ts';
import * as train from './train.ts';

/** `docs`, a workspace directory, or `shared` for anything that can affect every workspace. */
export function areaOf(path: string): string {
  const m = /^(apps|packages)\/[^/]+/u.exec(path);
  if (m !== null) return m[0];
  return path.startsWith('docs/') || /^[^/]+\.md$/u.test(path) ? 'docs' : 'shared';
}

export const names = (base: string, head: string): string[] =>
  git(['diff', '--name-only', '--no-renames', base, head])
    .split('\n')
    .filter((l) => l !== '');

/** The files a pull request changes. */
export const changedBy = (sha: string): string[] =>
  names(git(['merge-base', 'origin/main', sha]).trim(), sha);

/** `retry`: they failed, but only once. */
export type SlowTests = 'missing' | 'retry' | train.TestResult;

const SLOW = '.github/workflows/slow.yml';

/**
 * How a pull request's slow tests stand (slow.yml). `docs` needs none. `train` means that a train runs
 * them, not the branch: it is older than slow.yml, so GitHub cannot run it there, or it only took main
 * since they passed (T-887).
 */
export function slowTests(sha: string): SlowTests | 'docs' | 'train' {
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
 * Whether `ci` ran whole on this commit. It may leave most jobs out (T-887), and this reads what it did
 * instead of working out what it should have done. The job `coverage` runs only when every shard of the
 * unit and the integration tests passed, and is skipped in a short run.
 */
const ranWhole = (sha: string): boolean => github.checkResult(sha, 'coverage') === 'success';

/**
 * Whether a pull request may land only on the train: its own run was a short one, a train has to run its
 * slow tests, or it ever took main without changing its own work. Design documents need no train.
 */
export const rides = (sha: string): boolean =>
  !changedBy(sha).every(isDesign) &&
  (!ranWhole(sha) ||
    slowTests(sha) === 'train' ||
    sameChangeBefore('origin/main', sha) !== undefined);

/** What the phone app is built from. */
const PHONE =
  /^(apps\/mobile\/|packages\/(contracts|core|app-client)\/|pnpm-(lock|workspace)\.yaml$)/u;

/**
 * The image builds and the phone's emulator and iOS builds go along. They are shown on the pull request
 * but do not hold it (images.yml, mobile.yml, mobile-ios.yml).
 */
export function startSlowTests(p: github.Pull): void {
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
