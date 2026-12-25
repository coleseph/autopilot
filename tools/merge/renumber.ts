/**
 * Migration numbering (T-809). Numbers follow merge order: drizzle skips a migration whose journal
 * `when` is not later than the last one applied, so a branch takes the next free number after main's
 * last migration, and a `when` later than main's, each time it is made ready to merge.
 */
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';

const Entry = z.object({
  idx: z.number().int(),
  version: z.string(),
  when: z.number().int(),
  tag: z.string().regex(/^\d{4}_[a-z0-9_]+$/u),
  breakpoints: z.boolean(),
});
export const Journal = z.object({
  version: z.string(),
  dialect: z.string(),
  entries: z.array(Entry),
});
export type Journal = z.infer<typeof Journal>;

export interface Rename {
  readonly from: string;
  readonly to: string;
}
export interface Plan {
  readonly journal: Journal;
  /** Tags that change, in order. Empty when the branch is already right. */
  readonly renames: readonly Rename[];
}

const numberOf = (tag: string): number => Number(tag.slice(0, 4));
const nameOf = (tag: string): string => tag.slice(5);

/**
 * main's journal followed by the branch's own migrations, renumbered. `branch` is the branch's own
 * journal (before main is merged in) and `own` the tags of the SQL files main does not have.
 */
export function planMigrations(
  main: Journal,
  branch: Journal,
  own: readonly string[],
  now: number,
): Plan {
  const mainTags = new Set(main.entries.map((e) => e.tag));
  const clash = own.find((t) => mainTags.has(t));
  if (clash !== undefined) throw new Error(`${clash} is already on main and cannot be changed`);
  const mine = own.map((tag) => {
    const e = branch.entries.find((x) => x.tag === tag);
    if (e === undefined) throw new Error(`${tag}.sql is not in the branch's journal`);
    return e;
  });
  mine.sort((a, b) => a.idx - b.idx);

  const last = main.entries.at(-1);
  let number = last === undefined ? 0 : numberOf(last.tag) + 1;
  let when = last?.when ?? 0;
  // Keep the branch's `when` values while they still come after main's, so a second run changes nothing.
  const inOrder = mine.every((e, i) => e.when > (i === 0 ? when : (mine[i - 1]?.when ?? 0)));
  const entries = [...main.entries];
  const renames: Rename[] = [];
  for (const e of mine) {
    const tag = `${String(number).padStart(4, '0')}_${nameOf(e.tag)}`;
    if (tag !== e.tag) renames.push({ from: e.tag, to: tag });
    when = inOrder ? e.when : Math.max(now, when + 1);
    entries.push({ ...e, idx: entries.length, tag, when });
    number += 1;
  }
  return { journal: { ...main, entries }, renames };
}

/**
 * Whether `branch` is main's journal, unchanged, with only later entries added. journal.test.ts checks
 * the order and that every SQL file is listed, but cannot know what main's entries were.
 */
export const extendsMain = (main: Journal, branch: Journal): boolean =>
  main.entries.every((e, i) => isDeepStrictEqual(e, branch.entries[i]));

/** Rewrites whole tags in one pass, so 0093 -> 0094 and 0094 -> 0095 cannot chain. */
export function renameTags(text: string, renames: readonly Rename[]): string {
  if (renames.length === 0) return text;
  const to = new Map(renames.map((r) => [r.from, r.to]));
  const any = new RegExp(`(?<![0-9a-z_])(${[...to.keys()].join('|')})(?![0-9a-z_])`, 'gu');
  return text.replace(any, (tag) => to.get(tag) ?? tag);
}
