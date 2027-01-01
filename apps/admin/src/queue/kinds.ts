/**
 * The one staff work queue (T-860): every kind of thing that waits for a person on staff, the role
 * that may see it, how long staff promise to take to look at it, and the page where the audited
 * action is. A role sees only its kinds, their items and their counts; a kind not listed here is not
 * in the queue, and `queue.unit.test.ts` fails when a staff list exists in the database without a
 * row here, so a new producer cannot be forgotten. Pure.
 */
import { STAFF_TASK_KINDS, type StaffRole, type StaffTaskKind } from '@autopilot/contracts';

export interface StaffTask {
  readonly kind: string;
  /** The id of the thing that waits (never a person's name or text). */
  readonly ref: string;
  /** When it began waiting, or null when the source does not say yet. */
  readonly since: Date | null;
}

interface QueueItem extends StaffTask {
  readonly label: string;
  readonly path: string;
  /** `since` plus the promise; null with no `since`. */
  readonly promiseAt: Date | null;
  readonly overdue: boolean;
}

/** One line of the summary at the top of the page, for one kind the role may see. */
interface KindSummary {
  readonly kind: string;
  readonly label: string;
  readonly waiting: number;
  /** Began waiting in the last 24 hours (items with no start time are not counted). */
  readonly arrivedLastDay: number;
  /** Not yet overdue, and due within 24 hours. */
  readonly dueWithinDay: number;
  readonly overdue: number;
}

export interface QueueView {
  readonly summary: readonly KindSummary[];
  readonly items: readonly QueueItem[];
  readonly counts: Readonly<Record<string, number>>;
  readonly overdue: number;
}

/** The kinds a role may see. Default deny: an unknown role sees none. */
export function kindsFor(role: StaffRole | null | undefined): readonly StaffTaskKind[] {
  if (role === 'admin') return STAFF_TASK_KINDS;
  if (role === 'support') return STAFF_TASK_KINDS.filter((k) => k.role === 'support');
  return [];
}

/**
 * The queue a role sees: items of its kinds only, overdue ones first, then the oldest. Tasks of a
 * kind the role may not see are dropped, so neither an item nor a count leaks.
 */
export function buildQueue(
  tasks: readonly StaffTask[],
  role: StaffRole | null | undefined,
  now: Date,
): QueueView {
  const kinds = new Map(kindsFor(role).map((k) => [k.kind, k]));
  const items: QueueItem[] = [];
  for (const t of tasks) {
    const k = kinds.get(t.kind);
    if (k === undefined) continue;
    const promiseAt =
      t.since === null ? null : new Date(t.since.getTime() + k.promiseHours * 3_600_000);
    items.push({
      ...t,
      label: k.label,
      path: k.path,
      promiseAt,
      overdue: promiseAt !== null && promiseAt.getTime() < now.getTime(),
    });
  }
  items.sort(
    (a, b) =>
      Number(b.overdue) - Number(a.overdue) ||
      (a.since?.getTime() ?? Infinity) - (b.since?.getTime() ?? Infinity),
  );
  const counts: Record<string, number> = Object.fromEntries([...kinds.keys()].map((k) => [k, 0]));
  for (const i of items) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
  const day = 24 * 3_600_000;
  const summary = [...kinds.values()].map((k) => {
    const mine = items.filter((i) => i.kind === k.kind);
    return {
      kind: k.kind,
      label: k.label,
      waiting: mine.length,
      arrivedLastDay: mine.filter(
        (i) => i.since !== null && i.since.getTime() > now.getTime() - day,
      ).length,
      dueWithinDay: mine.filter(
        (i) => !i.overdue && i.promiseAt !== null && i.promiseAt.getTime() <= now.getTime() + day,
      ).length,
      overdue: mine.filter((i) => i.overdue).length,
    };
  });
  return { summary, items, counts, overdue: items.filter((i) => i.overdue).length };
}
