/**
 * Lists of independent rows (T-861). Every item with a table adds a line at the end of the same few
 * lists, and git calls that a conflict although nobody edited anybody's line. `merge:prep` keeps both
 * sides there, main's first, and prints what it kept.
 *
 * It does so only when, at every conflict in the file, both sides did nothing but add whole rows, and no
 * row name is on both sides. Anything else is a real conflict and is left to a person or a session. The
 * type checker, the register check and the tests then judge the result like any other code.
 */

/** The files, each with the pattern that finds a row's name (first group) at the start of a row. */
const ROW_LISTS: readonly (readonly [RegExp, RegExp])[] = [
  [/^docs\/security\/register\/tables\/[^/]+\.py$/u, /^table\("([a-z0-9_]+)"/u],
  [/^packages\/db\/src\/table-owners\.ts$/u, /^ {2}([a-z0-9_]+): \{/u],
  [/^packages\/core\/src\/privacy\/retention-rules\.ts$/u, /^ {4}table: '([a-z0-9_]+)',$/u],
  [
    /^packages\/(db\/src\/(schema\/)?|core\/src\/)index\.ts$/u,
    /^(?:export (?:type )?(?:\*|\{.*\})|\}) from '([^']+)';$/u,
  ],
];

export const rowName = (path: string): RegExp | undefined =>
  ROW_LISTS.find(([file]) => file.test(path))?.[1];

/** Longer than git's own markers, so nothing in a file reads as one. */
export const MARKER_SIZE = 40;
const mark = (c: string): string => c.repeat(MARKER_SIZE);

type Side = 'both' | 'main' | 'base' | 'branch';
const isMark = (line: string, c: string): boolean =>
  line === mark(c) || line.startsWith(`${mark(c)} `);
const NEXT: Readonly<Record<Side, readonly [string, Side]>> = {
  both: ['<', 'main'],
  main: ['|', 'base'],
  base: ['=', 'branch'],
  branch: ['>', 'both'],
};

export interface Kept {
  readonly text: string;
  /** The names of the rows at the places where both sides had added some. */
  readonly rows: readonly string[];
}

/**
 * `merged` is the output of `git merge-file --diff3 --marker-size=MARKER_SIZE` with main's side first.
 * Undefined when a conflict in it is more than rows added by both sides.
 */
export function keepBothRows(merged: string, name: RegExp): Kept | undefined {
  const out: string[] = [];
  const rows: string[] = [];
  let side: Side = 'both';
  let names: { main: string[]; branch: string[] } = { main: [], branch: [] };
  for (const line of merged.split('\n')) {
    const [marker, next]: readonly [string, Side] = NEXT[side];
    if (isMark(line, marker)) {
      if (side === 'branch') {
        const { main, branch } = names;
        if (main.length === 0 || branch.length === 0) return undefined;
        if (branch.some((n) => main.includes(n))) return undefined;
        rows.push(...main, ...branch);
        names = { main: [], branch: [] };
      }
      side = next;
      continue;
    }
    // A line both sides had before: one of them changed or removed it.
    if (side === 'base') return undefined;
    out.push(line);
    const found = side === 'both' ? undefined : name.exec(line)?.[1];
    if (found !== undefined && side !== 'both') names[side].push(found);
  }
  return side === 'both' && rows.length > 0 ? { text: out.join('\n'), rows } : undefined;
}
