/**
 * docs/plan/trace-reasons.json holds one independent entry for each criterion, and most items add or
 * remove one (T-887). JSON makes neighbours of all of them, because the last one has no comma, so git
 * calls almost every pair of changes a conflict. `merge:prep` merges the file by entry instead. Two
 * different changes to the same entry stay a conflict.
 */
import { z } from 'zod';

export const REASONS = 'docs/plan/trace-reasons.json';

const Entries = z.record(z.string(), z.unknown());
type Entries = z.infer<typeof Entries>;

const write = (e: Entries): string => `${JSON.stringify(e, null, 2)}\n`;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Main's file with the branch's own changes: in main's order, with the branch's new entries last.
 * Undefined when both changed one entry in different ways, or the file is not written as this writes it.
 */
export function mergeReasons(base: string, main: string, branch: string): string | undefined {
  let sides: Entries[];
  try {
    sides = [base, main, branch].map((t) => Entries.parse(JSON.parse(t)));
  } catch {
    return undefined;
  }
  const [was, theirs, ours] = sides as [Entries, Entries, Entries];
  if (write(theirs) !== main || write(ours) !== branch) return undefined;
  const out: Entries = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(ours), ...Object.keys(was)])) {
    const [b, m, o] = [was[key], theirs[key], ours[key]];
    if (!same(b, m) && !same(b, o) && !same(m, o)) return undefined;
    const kept = same(b, o) ? m : o;
    if (kept !== undefined) out[key] = kept;
  }
  return write(out);
}
