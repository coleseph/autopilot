/**
 * The one staff work queue (T-860): every kind of thing that waits for a person on staff, the role
 * that may see it, how long staff promise to take to look at it, and the console page where the
 * audited action is. The admin page, the overdue alarm and the daily summary all read this list. A
 * kind not listed here is not in the queue; a test fails when a staff list exists in the database
 * without a row here or an entry in NOT_A_QUEUE.
 */
import type { StaffRole } from './support';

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
    source: 'support_boards_unconfirmed_aged',
  },
];

/** Staff lists that are not work to do: the per-account reads and the grant list. */
export const NOT_A_QUEUE: readonly string[] = [
  'support_list_grants',
  'support_read_account',
  'support_read_agent_activity',
  'support_read_applications_summary',
  'support_read_inbox_summary',
  'support_read_profile_structure',
  'support_revoke_sessions_target',
  // T-860: the list without ages, still called by the release that is running. The queue reads
  // support_boards_unconfirmed_aged; this one is dropped in a later release.
  'support_boards_unconfirmed',
  // T-959: the per-system send switches and pilot record, a setting to read, not work that waits.
  'support_send_routes',
  // T-971: the weekly source-finder report, a report to read, not work that waits.
  'support_source_finder_reports',
  // T-828 part 3: the crawler page and the board lookup, readings of how the crawl is doing and of
  // one board the operator asked for. Nothing in them waits for a person; a paused board is the
  // crawl_paused kind.
  'support_crawl_backlogs',
  'support_crawl_board',
  'support_crawl_measures',
  'support_crawl_reasons',
  'support_crawl_worst',
];
