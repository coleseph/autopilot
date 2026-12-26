/**
 * What the watcher opens after one page was fetched (T-953 D5). Pure: the caller reads the page's
 * last state and the clock. The watcher opens a task; it never changes an entry, a confirmation or a
 * decision (AC 4), so this module returns drafts and nothing else.
 */
import type { TermsTaskKind } from '@autopilot/db';
import type { TermsWatchTarget } from './targets.js';

/** Failed fetches in a row before the page counts as unreachable. */
export const UNREACHABLE_AFTER = 3;
/** Days before `rereadBy` that a re-read task is opened. */
export const REREAD_NOTICE_DAYS = 30;

export type FetchOutcome = { readonly ok: true; readonly hash: string } | { readonly ok: false };

export interface PagePlanInput {
  readonly target: TermsWatchTarget;
  readonly outcome: FetchOutcome;
  /** Hash of the newest good fetch before this one, or null if none. */
  readonly lastHash: string | null;
  /** Failed fetches in a row before this one. */
  readonly failuresBefore: number;
  /** Today, as an ISO date. */
  readonly today: string;
}

export interface PlannedTask {
  readonly kind: TermsTaskKind;
  readonly entries: readonly string[];
  readonly oldHash: string | null;
  readonly newHash: string | null;
}

const DAY_MS = 86_400_000;
const daysUntil = (iso: string, today: string): number =>
  Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);

export function planPageTasks(i: PagePlanInput): PlannedTask[] {
  const all = i.target.entries.map((e) => e.key);
  const tasks: PlannedTask[] = [];
  if (i.outcome.ok) {
    // The first good fetch is the baseline: it raises no task.
    if (i.lastHash !== null && i.lastHash !== i.outcome.hash)
      tasks.push({ kind: 'changed', entries: all, oldHash: i.lastHash, newHash: i.outcome.hash });
  } else if (i.failuresBefore + 1 >= UNREACHABLE_AFTER) {
    tasks.push({ kind: 'unreachable', entries: all, oldHash: i.lastHash, newHash: null });
  }
  const due = i.target.entries
    .filter((e) => daysUntil(e.rereadBy, i.today) <= REREAD_NOTICE_DAYS)
    .map((e) => e.key);
  if (due.length > 0)
    tasks.push({ kind: 'reread_due', entries: due, oldHash: null, newHash: null });
  return tasks;
}
