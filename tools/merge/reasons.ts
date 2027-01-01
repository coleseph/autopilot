/**
 * docs/plan/trace-reasons.json holds one independent entry for each criterion, and most items add or
 * remove one (T-887). JSON makes neighbours of all of them, because the last one has no comma, so git
 * calls almost every pair of changes a conflict. `merge:prep` merges the file by entry instead. Two
 * different changes to the same entry stay a conflict.
 *
 * Every entry keeps its text as it was written, spaces included, so that nothing but the branch's own
 * entries counts as its change (carry.ts).
 */

export const REASONS = 'docs/plan/trace-reasons.json';

type Entries = ReadonlyMap<string, string>;

const write = (e: Entries): string => `{\n${[...e.values()].join(',\n')}\n}`;

/** Each entry's text without its comma, by criterion. Undefined when the file is not only that. */
function read(text: string): Entries | undefined {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^ *"([^"]+)": \{\n(?: +"[a-z]+": .*\n)+ *\}/gmu))
    out.set(m[1] ?? '', m[0]);
  // Some copies have no last line break. The result ends as main's file does.
  return write(out) === text.trimEnd() ? out : undefined;
}

/**
 * What a branch did to the file, as the text of the entries it removed and added. A diff of the lines
 * also shows a comma, or another entry's brace, that moved because main's neighbours did, and a
 * reviewer's approval would end there. Undefined when a side does not read as entries.
 */
export function reasonsChange(
  before: string,
  after: string,
): { removed: string[]; added: string[] } | undefined {
  const [was, now] = [read(before), read(after)];
  if (was === undefined || now === undefined) return undefined;
  const only = (a: Entries, b: Entries): string[] =>
    [...a]
      .filter(([key, text]) => b.get(key) !== text)
      .sort(([x], [y]) => (x < y ? -1 : 1))
      .flatMap(([, text]) => text.split('\n'));
  return { removed: only(was, now), added: only(now, was) };
}

/**
 * Main's file with the branch's own changes: in main's order.
 * Undefined when both changed one entry in different ways, or a file does not read as entries.
 */
export function mergeReasons(base: string, main: string, branch: string): string | undefined {
  const [was, theirs, ours] = [read(base), read(main), read(branch)];
  if (was === undefined || theirs === undefined || ours === undefined) return undefined;
  const kept = new Map<string, string | undefined>();
  for (const key of new Set([...theirs.keys(), ...ours.keys()])) {
    const [b, m, o] = [was.get(key), theirs.get(key), ours.get(key)];
    if (b !== m && b !== o && m !== o) return undefined;
    kept.set(key, b === o ? m : o);
  }
  // Main's order. A new entry stays below the one that the branch put it under, or at the end, so that it
  // still reads as the same change.
  const order = [...theirs.keys()];
  [...ours.keys()].forEach((key, i, all) => {
    if (theirs.has(key)) return;
    const last = all.slice(i).every((k) => !theirs.has(k));
    order.splice(last ? order.length : order.indexOf(all[i - 1] ?? '') + 1, 0, key);
  });
  const out = new Map(
    order.flatMap((key): [string, string][] => {
      const text = kept.get(key);
      return text === undefined ? [] : [[key, text]];
    }),
  );
  return `${write(out)}${main.endsWith('\n') ? '\n' : ''}`;
}
