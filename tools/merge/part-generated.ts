/**
 * A file that is generated only between its markers, with prose around them that somebody wrote (T-887).
 * The generated part is treated like any generated file. The prose is reviewed work: an edit to it voids an
 * approval (carry.ts), and prep merges it as source and never drops a side (prep.ts).
 */
import { type FileChange, git, parsePatch } from './diff.ts';

const PART_GENERATED: readonly string[] = ['docs/security/threat-model.md'];
export const isPartGenerated = (p: string): boolean => PART_GENERATED.includes(p);

/** The text with every generated part emptied. The generator fills it again from its markers. */
export const byHand = (text: string): string =>
  text.replace(/(<!-- BEGIN GENERATED: (\S+) -->\n)[\s\S]*?(<!-- END GENERATED: \2 -->)/gu, '$1$3');

/** What a change does to the prose, or nothing when it moves only the generated part. */
export function proseChange(
  path: string,
  before: string,
  after: string,
  cwd?: string,
): FileChange[] {
  const [from, to] = [before, after].map((text) =>
    git(['hash-object', '-w', '--stdin'], cwd, byHand(text)).trim(),
  ) as [string, string];
  if (from === to) return [];
  // One line of context for the reason in diff.ts.
  const patch = git(['diff', '-U1', '--no-color', from, to], cwd);
  return [{ oldPath: path, path, status: 'modified', ...parsePatch(patch) }];
}
