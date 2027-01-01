/**
 * The one staff work queue (T-860): every kind of thing that waits for a person on staff, the role
 * that may see it, how long staff promise to take to look at it, and the page where the audited
 * action is. A role sees only its kinds, their items and their counts; a kind not listed here is not
 * in the queue, and `queue.unit.test.ts` fails when a staff list exists in the database without a
 * row here, so a new producer cannot be forgotten. Pure.
 */
import type { StaffRole } from '@autopilot/contracts';

export interface StaffTaskKind {
  readonly kind: string;
  /** The role that may see the kind. An admin sees every kind. */
  readonly role: StaffRole;
  readonly label: string;
  /** Staff promise to look at an item within this many hours of when it began waiting. */
  readonly promiseHours: number;
  /** The existing console page with the audited action. */
  readonly path: string;
  /** The database function that lists the kind (a `support_*` SECURITY DEFINER function). */
  readonly source: string;
}

export const STAFF_TASK_KINDS: readonly StaffTaskKind[] = [
  {
    kind: 'outbox_dead',
    role: 'admin',
    label: 'A background task failed every retry',
    promiseHours: 24,
    path: '/outbox',
    source: 'support_outbox_dead',
  },
  {
    kind: 'crawl_paused',
    role: 'admin',
    label: 'A crawl board is paused for review',
    promiseHours: 72,
    path: '/crawl',
    source: 'support_crawl_paused',
  },
  {
    kind: 'board_unconfirmed',
    role: 'admin',
    label: 'A board a person added is not confirmed',
    promiseHours: 168,
    path: '/boards',
    source: 'support_boards_unconfirmed',
  },
];

/** Staff lists that are not work to do: a grant list and the per-account reads, each behind a grant. */
export const NOT_A_QUEUE: readonly string[] = [
  'support_list_grants',
  'support_read_account',
  'support_read_agent_activity',
  'support_read_applications_summary',
  'support_read_inbox_summary',
  'support_read_profile_structure',
  'support_revoke_sessions_target',
];

export interface StaffTask {
  readonly kind: string;
  /** The id of the thing that waits (never a person's name or text). */
  readonly ref: string;
  /** When it began waiting, or null when the source does not say yet. */
  readonly since: Date | null;
}

export interface QueueItem extends StaffTask {
  readonly label: string;
  readonly path: string;
  /** `since` plus the promise; null with no `since`. */
  readonly promiseAt: Date | null;
  readonly overdue: boolean;
}

export interface QueueView {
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
  return { items, counts, overdue: items.filter((i) => i.overdue).length };
}
