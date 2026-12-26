/**
 * Whether a reviewer's verdict at one head still describes another (the watchdog's merge-only check).
 * `pnpm merge:prep` takes main, renumbers the branch's migrations and rebuilds the generated files, and
 * each of those pushes a new head. The change the reviewers read stays the same, so its verdicts carry.
 * Anything else, one more line, an edited migration or an extra journal entry, needs a new review.
 */
import { changesBetween, fileAt, fingerprint, git } from './diff.ts';
import { isGenerated, JOURNAL, LOCKFILE } from './prep.ts';
import { extendsMain, Journal } from './renumber.ts';

/**
 * A hash of what the reviewers read: every file the change touches except the generated ones, with
 * migration numbers left out. The lockfile counts, because nothing in CI can tell a wrong package in it.
 */
export function reviewedWork(base: string, sha: string, cwd?: string): string {
  return fingerprint(
    changesBetween(base, sha, cwd).filter((c) => c.path === LOCKFILE || !isGenerated(c.path)),
  );
}

const readJournal = (text: string | undefined): Journal | undefined =>
  text === undefined ? undefined : Journal.parse(JSON.parse(text));

/**
 * The journal entries `sha` adds to the main it was built on, with their numbers left out, or
 * undefined when it rewrites one of main's entries (prep only ever appends).
 */
export function ownEntries(base: string, sha: string, cwd?: string): string[] | undefined {
  const from = git(['merge-base', base, sha], cwd).trim();
  const before = readJournal(fileAt(from, JOURNAL, cwd)) ?? { entries: [] };
  const after = readJournal(fileAt(sha, JOURNAL, cwd)) ?? { entries: [] };
  if (!extendsMain(before as Journal, after as Journal)) return undefined;
  return after.entries.slice(before.entries.length).map((e) => e.tag.slice(5));
}

/**
 * True when `newHead` changes exactly what `oldHead` did: the same reviewed lines after the migration
 * numbers are left out, the same migrations (their SQL is part of the reviewed lines, byte for byte),
 * and the same journal entries, appended to main's. A commit that is gone counts as different.
 */
export function isRenumberOnly(
  base: string,
  oldHead: string,
  newHead: string,
  cwd?: string,
): boolean {
  try {
    if (reviewedWork(base, oldHead, cwd) !== reviewedWork(base, newHead, cwd)) return false;
    const [was, now] = [ownEntries(base, oldHead, cwd), ownEntries(base, newHead, cwd)];
    return was !== undefined && now !== undefined && was.join('\n') === now.join('\n');
  } catch {
    return false;
  }
}
