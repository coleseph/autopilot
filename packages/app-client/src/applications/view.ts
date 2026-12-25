/**
 * Applications pipeline, view model (T-505, doc 07 section 2). Pure: no I/O. Every application
 * state of doc 04 section 4 belongs to exactly one board column, so no application can disappear
 * from the board; a test fails when a state is added to the state machine without a column.
 * Linked emails carry a classification and a date only, never a subject or body (S2).
 */
import { APPLICATION_STATES, type ApplicationState, type Lane } from '@autopilot/contracts';

export interface PipelineColumn {
  readonly id: string;
  readonly label: string;
  readonly states: readonly ApplicationState[];
}

export const PIPELINE_COLUMNS: readonly PipelineColumn[] = [
  { id: 'found', label: 'Found', states: ['discovered', 'matched', 'skipped'] },
  { id: 'queued', label: 'Queued', states: ['queued'] },
  {
    id: 'preparing',
    label: 'Preparing',
    states: ['drafting', 'drafted', 'awaiting_review', 'approved', 'auto_ready', 'manual_prep'],
  },
  { id: 'needs_you', label: 'Needs you', states: ['needs_you'] },
  {
    id: 'submitted',
    label: 'Submitted',
    states: ['submitting', 'submitted', 'failed_retryable', 'failed_final'],
  },
  { id: 'replied', label: 'Replied', states: ['acknowledged', 'assessment'] },
  { id: 'interview', label: 'Interview', states: ['interview_requested', 'interviewing'] },
  {
    id: 'closed',
    label: 'Offer and closed',
    states: ['offer', 'rejected', 'ghosted', 'withdrawn'],
  },
];

export const STATE_LABEL: Readonly<Record<ApplicationState, string>> = {
  discovered: 'Discovered',
  matched: 'Matched',
  skipped: 'Skipped',
  queued: 'Queued',
  drafting: 'Drafting',
  drafted: 'Drafted',
  awaiting_review: 'Ready for your review',
  approved: 'Approved, ready to submit',
  auto_ready: 'Ready to send automatically',
  manual_prep: 'Prepared for you to send',
  needs_you: 'Needs you',
  submitting: 'Submitting',
  submitted: 'Submitted',
  failed_retryable: 'Submit failed, will retry',
  failed_final: 'Submit failed',
  acknowledged: 'Acknowledged',
  assessment: 'Assessment',
  interview_requested: 'Interview requested',
  interviewing: 'Interviewing',
  rejected: 'Rejected',
  offer: 'Offer',
  ghosted: 'No reply',
  withdrawn: 'Withdrawn',
};

export const LANE_LABEL: Readonly<Record<Lane, string>> = {
  auto: 'Auto',
  one_tap: 'One-tap',
  manual: 'Manual',
};

export interface StrengthPart {
  readonly label: string;
  /** 0 to 100. */
  readonly score: number;
}

export interface LinkedEmail {
  readonly id: string;
  /** Classifier label, such as "Interview request". Never a subject or body. */
  readonly kindLabel: string;
  readonly receivedAt: string;
}

export interface TimelineEntry {
  readonly at: string;
  readonly label: string;
  /** Who acted: you, the system, or an agent. */
  readonly actor: 'you' | 'system' | 'agent';
}

export interface PipelineApplication {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly profile: string;
  readonly state: ApplicationState;
  readonly lane: Lane | null;
  readonly updatedAt: string;
  /** Overall strength, 0 to 100, from the match score. Null before matching finishes. */
  readonly strength: number | null;
  readonly strengthParts: readonly StrengthPart[];
  readonly timeline: readonly TimelineEntry[];
  readonly emails: readonly LinkedEmail[];
  /** CO-16: the posting is under review; the page says so and offers no way to fill it. */
  readonly postingUnderReview: boolean;
}

export function columnOf(state: ApplicationState): PipelineColumn {
  const col = PIPELINE_COLUMNS.find((c) => c.states.includes(state));
  if (col === undefined) throw new Error(`state ${state} has no pipeline column`);
  return col;
}

export interface Filter {
  readonly profile?: string | undefined;
  readonly column?: string | undefined;
}

export function applyFilter(
  apps: readonly PipelineApplication[],
  f: Filter,
): PipelineApplication[] {
  return apps.filter(
    (a) =>
      (f.profile === undefined || f.profile === '' || a.profile === f.profile) &&
      (f.column === undefined || f.column === '' || columnOf(a.state).id === f.column),
  );
}

export interface BoardColumn {
  readonly column: PipelineColumn;
  readonly items: readonly PipelineApplication[];
}

/** Every column is present, in order, even when empty; items are newest first. */
export function buildBoard(apps: readonly PipelineApplication[]): BoardColumn[] {
  return PIPELINE_COLUMNS.map((column) => ({
    column,
    items: apps
      .filter((a) => column.states.includes(a.state))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
  }));
}

export type SortKey = 'updated' | 'strength' | 'company';

export function buildTable(
  apps: readonly PipelineApplication[],
  sort: SortKey,
): PipelineApplication[] {
  const out = [...apps];
  if (sort === 'strength')
    out.sort((a, b) => (b.strength ?? -1) - (a.strength ?? -1) || a.id.localeCompare(b.id));
  else if (sort === 'company')
    out.sort((a, b) => a.company.localeCompare(b.company) || a.id.localeCompare(b.id));
  else out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return out;
}

/** The sort choices, in the order both web's Sort by select and the phone's sort sheet list them. */
export const SORT_OPTIONS: readonly { readonly key: SortKey; readonly label: string }[] = [
  { key: 'updated', label: 'Last updated' },
  { key: 'strength', label: 'Strength' },
  { key: 'company', label: 'Company' },
];

/**
 * The one step an application offers (T-918 D6), shared so web and the phone agree. A posting under
 * review (CO-16) is never opened for review, approval or fill, so it offers nothing.
 */
export type NextAction =
  | { readonly kind: 'review'; readonly label: string }
  | { readonly kind: 'copy_sheet'; readonly label: string }
  | null;

export function nextActionFor(
  app: Pick<PipelineApplication, 'state' | 'postingUnderReview'>,
): NextAction {
  if (app.postingUnderReview) return null;
  if (app.state === 'awaiting_review' || app.state === 'approved' || app.state === 'needs_you') {
    return { kind: 'review', label: 'Open the review screen' };
  }
  if (app.state === 'manual_prep') return { kind: 'copy_sheet', label: 'Open the copy sheet' };
  return null;
}

export function parseSort(v: string | undefined): SortKey {
  return v === 'strength' || v === 'company' ? v : 'updated';
}

export function parseView(v: string | undefined): 'board' | 'table' {
  return v === 'table' ? 'table' : 'board';
}

export function profilesOf(apps: readonly PipelineApplication[]): string[] {
  return [...new Set(apps.map((a) => a.profile))].sort();
}

/** Keeps a score inside 0..100 and whole, so a bad source value cannot break the meter. */
export function clampScore(n: number): number {
  return Number.isFinite(n) ? Math.min(100, Math.max(0, Math.round(n))) : 0;
}

export const ALL_STATES_COVERED: boolean = APPLICATION_STATES.every((s) =>
  PIPELINE_COLUMNS.some((c) => c.states.includes(s)),
);
