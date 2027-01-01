/**
 * Whether a reviewer's verdict at one head still describes another (the watchdog's merge-only check).
 * `pnpm merge:prep` takes main, renumbers the branch's migrations and rebuilds the generated files, and
 * each of those pushes a new head. The change the reviewers read stays the same, so its verdicts carry.
 * Anything else, one more line, an edited migration or an extra journal entry, needs a new review.
 */
import { z } from 'zod';
import { changesBetween, fileAt, fingerprint, git } from './diff.ts';
import { isPartGenerated, proseChange } from './part-generated.ts';
import { EXPORTS_BUDGET, isGenerated, JOURNAL, LOCKFILE } from './prep.ts';
import { extendsMain, Journal } from './renumber.ts';

const Budget = z.record(z.string(), z.number());

/** Whether no number in the budget is higher than before. A file that is new, or reads badly, is not. */
function onlyLowered(before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || after === undefined) return false;
  try {
    const [was, now] = [Budget.parse(JSON.parse(before)), Budget.parse(JSON.parse(after))];
    return Object.keys({ ...was, ...now }).every((k) => (now[k] ?? Infinity) <= (was[k] ?? -1));
  } catch {
    return false;
  }
}

/**
 * A hash of what the reviewers read: every file the change touches except the generated ones, with
 * migration numbers left out. The lockfile counts, because nothing in CI can tell a wrong package in it.
 * Of a file that is generated in part, the prose counts. A budget of unused exports that only falls does
 * not count: the gate is then stricter, and CI counts again.
 */
export function reviewedWork(base: string, sha: string, cwd?: string): string {
  const from = git(['merge-base', base, sha], cwd).trim();
  return fingerprint(
    changesBetween(base, sha, cwd).flatMap((c) => {
      if (c.path === LOCKFILE || !isGenerated(c.path)) return [c];
      const [before, after] = [fileAt(from, c.oldPath, cwd), fileAt(sha, c.path, cwd)];
      if (c.path === EXPORTS_BUDGET) return onlyLowered(before, after) ? [] : [c];
      if (!isPartGenerated(c.path)) return [];
      // Added, deleted or renamed: all of it is the reviewer's to read.
      if (c.status !== 'modified' || before === undefined || after === undefined) return [c];
      return proseChange(c.path, before, after, cwd);
    }),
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

/** A commit, and the main (or the train so far) that its change is measured from. */
export interface Change {
  readonly base: string;
  readonly head: string;
}

/**
 * True when both change exactly the same: the same reviewed lines after the migration numbers are left
 * out, the same migrations (their SQL is part of the reviewed lines, byte for byte), and the same journal
 * entries, appended to their base's. A commit that is gone counts as different.
 */
export function sameWork(a: Change, b: Change, cwd?: string): boolean {
  try {
    if (reviewedWork(a.base, a.head, cwd) !== reviewedWork(b.base, b.head, cwd)) return false;
    const [was, now] = [a, b].map((c) => ownEntries(c.base, c.head, cwd));
    return was !== undefined && now !== undefined && was.join('\n') === now.join('\n');
  } catch {
    return false;
  }
}

/** True when `newHead` changes exactly what `oldHead` did. */
export const isRenumberOnly = (
  base: string,
  oldHead: string,
  newHead: string,
  cwd?: string,
): boolean => sameWork({ base, head: oldHead }, { base, head: newHead }, cwd);
