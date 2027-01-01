/** Reads what a pull request changes, straight from git (T-809). No GitHub calls here. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { REASONS, reasonsChange } from './reasons.ts';

export interface FileChange {
  /** Path on the base side. Equal to `path` unless the file was renamed. */
  readonly oldPath: string;
  readonly path: string;
  readonly status: 'added' | 'deleted' | 'modified' | 'renamed';
  readonly removed: readonly string[];
  readonly added: readonly string[];
}

export function git(args: readonly string[], cwd = process.cwd(), input?: string): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    ...(input === undefined ? {} : { input }),
  });
}

/** The file at `ref`, or undefined when that ref does not have it. */
export function fileAt(ref: string, path: string, cwd?: string): string | undefined {
  if (git(['ls-tree', '--name-only', ref, '--', path], cwd).trim() === '') return undefined;
  return git(['show', `${ref}:${path}`], cwd);
}

const STATUS: Readonly<Partial<Record<string, FileChange['status']>>> = {
  A: 'added',
  D: 'deleted',
  M: 'modified',
  T: 'modified',
  R: 'renamed',
};

/** `git diff --name-status -z` output: status, path, and a second path for a rename. */
export function parseNameStatus(
  out: string,
): { status: FileChange['status']; oldPath: string; path: string }[] {
  const parts = out.split('\0').filter((p) => p !== '');
  const files: { status: FileChange['status']; oldPath: string; path: string }[] = [];
  for (let i = 0; i < parts.length;) {
    const status = STATUS[(parts[i] ?? '').charAt(0)];
    const oldPath = parts[i + 1];
    if (status === undefined || oldPath === undefined)
      throw new Error(`unreadable git status: ${parts[i] ?? ''}`);
    const path = status === 'renamed' ? parts[i + 2] : oldPath;
    if (path === undefined) throw new Error(`rename of ${oldPath} has no target`);
    files.push({ status, oldPath, path });
    i += status === 'renamed' ? 3 : 2;
  }
  return files;
}

/** Removed and added lines of a unified diff of one file, without the headers. */
export function parsePatch(patch: string): { removed: string[]; added: string[] } {
  const removed: string[] = [];
  const added: string[] = [];
  let inHunk = false;
  for (const line of patch.split('\n')) {
    if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('-')) removed.push(line.slice(1));
    else if (inHunk && line.startsWith('+')) added.push(line.slice(1));
  }
  return { removed, added };
}

/** What `head` changes since it left `base`, like the "Files changed" tab. */
export function changesBetween(base: string, head: string, cwd?: string): FileChange[] {
  const from = git(['merge-base', base, head], cwd).trim();
  return parseNameStatus(git(['diff', '--name-status', '-z', '-M', from, head], cwd)).map((f) => {
    const paths = f.oldPath === f.path ? [f.path] : [f.oldPath, f.path];
    if (f.path === REASONS && f.status === 'modified') {
      const [before, after] = [from, head].map((ref) => fileAt(ref, REASONS, cwd) ?? '');
      const entries = reasonsChange(before ?? '', after ?? '');
      if (entries !== undefined) return { ...f, ...entries };
    }
    // One line of context, which parsePatch skips. With none, git cuts off the common end of both files
    // in blocks before it compares, and a row added to a list then shows shifted by a line or two,
    // depending on how far it stands from the end of the file.
    const patch = git(['diff', '-U1', '--no-color', '-M', from, head, '--', ...paths], cwd);
    return { ...f, ...parsePatch(patch) };
  });
}

/**
 * A hash of the changed content. Line numbers, commit ids and migration numbers are left out, so
 * `pnpm merge:prep` keeps it, and any edit to the change itself moves it.
 */
export function fingerprint(changes: readonly FileChange[]): string {
  const h = createHash('sha256');
  const rows = changes.map((c) =>
    JSON.stringify([c.status, c.oldPath, c.path, c.removed, c.added]).replace(
      /(?<![0-9a-z_])\d{4}_(?=[a-z])/gu,
      'NNNN_',
    ),
  );
  for (const row of rows.sort()) h.update(row);
  return h.digest('hex').slice(0, 12);
}
