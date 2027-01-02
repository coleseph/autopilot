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

/** Who acted on a timeline entry, as the detail page names them. */
export const ACTOR_LABEL: Readonly<Record<TimelineEntry['actor'], string>> = {
  you: 'You',
  system: 'Autopilot',
  agent: 'Agent (draft only)',
};

/** Only an application waiting on the person stands out; every other state is neutral. */
export function stateTone(state: ApplicationState): 'attention' | 'neutral' {
  return state === 'needs_you' ? 'attention' : 'neutral';
}

/** The one action the detail page offers for an application's state. */
export type NextStep =
  | { readonly kind: 'review'; readonly label: 'Open the review screen' }
  | { readonly kind: 'copy'; readonly label: 'Open the copy sheet' };

const REVIEWABLE: ReadonlySet<ApplicationState> = new Set([
  'awaiting_review',
  'approved',
  'needs_you',
]);

/**
 * The detail page's next step (web and phone): review while a draft waits on the person, the copy
 * sheet for a manual job, otherwise none. CO-16: a posting under review is never opened for review,
 * approval or fill, in any state.
 */
export function nextStepOf(
  a: Pick<PipelineApplication, 'state' | 'postingUnderReview'>,
): NextStep | null {
  if (a.postingUnderReview) return null;
  if (REVIEWABLE.has(a.state)) return { kind: 'review', label: 'Open the review screen' };
  if (a.state === 'manual_prep') return { kind: 'copy', label: 'Open the copy sheet' };
  return null;
}

export const OWN_SEND_LABEL = 'Send it yourself: the link and your answers';

const OWN_SEND_LEAD =
  'Automatic sending stopped for this application and nothing more is done on the site for you. You can send it in your own browser.';
const OWN_SEND_LEAD_AFTER_CLICK =
  "Automatic sending was interrupted after the form was submitted, so this may already have been sent. Check your email or the employer's site before you send it again.";

/**
 * The sentence above the link. After an interruption that followed the click the application may
 * already be with the employer, so the person is told to check first (they could apply twice).
 */
export function ownSendLead(a: Pick<PipelineApplication, 'handedBackAfterClick'>): string {
  return a.handedBackAfterClick === true ? OWN_SEND_LEAD_AFTER_CLICK : OWN_SEND_LEAD;
}

/** True when the latest hand-back in a timeline (oldest first) came after the click. */
export function lastHandBackAfterClick(
  moves: readonly { fromState: ApplicationState | null; toState: ApplicationState }[],
): boolean {
  const last = moves.filter((m) => isHandBack(m.fromState, m.toState)).at(-1);
  return last?.fromState === 'submitting';
}

/**
 * T-759 AC 4: an automatic attempt was handed back to the person (the runner stopped at a visible
 * check, an emailed code or a login, or automatic sending is closed on that site). They can send
 * it in their own browser from the copy sheet, with nothing installed. The API holds the same
 * rule (copy-sheet service) and refuses the sheet for any other application.
 */
export function ownSendOffered(
  a: Pick<PipelineApplication, 'state' | 'postingUnderReview' | 'handedBack'>,
): boolean {
  if (a.postingUnderReview || a.handedBack !== true) return false;
  return a.state === 'awaiting_review' || a.state === 'approved';
}

/** The two moves that hand an automatic attempt back: `demote_lane` and `submit_interrupted`. */
export function isHandBack(from: ApplicationState | null, to: ApplicationState): boolean {
  return (
    (from === 'auto_ready' && to === 'awaiting_review') ||
    (from === 'submitting' && to === 'needs_you')
  );
}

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
  /** Sent to the employer in the app (T-969): the detail page reads the receipt. */
  readonly hasReceipt: boolean;
  /** T-1014: this form carries the person's plain address, not the one they chose for replies. */
  readonly repliesToInbox: boolean;
  /** T-754 D17: the person told us they sent it and no site confirmed it. */
  readonly sentReported?: boolean;
  /** T-759: an automatic attempt was handed back to the person (see `ownSendOffered`). */
  readonly handedBack?: boolean;
  /** T-759: the latest hand-back came after the click: it may already have been sent. */
  readonly handedBackAfterClick?: boolean;
}

/** Said over the linked emails, where the person looks for an employer's reply. */
export const REPLIES_TO_INBOX_NOTE =
  "This employer's replies go straight to your inbox, not through the address you chose for replies.";

/** T-754 D17: the second mark, apart from a site's confirmation. */
const SENT_REPORTED_LABEL = 'Sent, you told me';

/** The state's label, or "Sent, you told me" when only the person's word says it was sent. */
export function stateLabelOf(a: Pick<PipelineApplication, 'state' | 'sentReported'>): string {
  return a.sentReported === true ? SENT_REPORTED_LABEL : STATE_LABEL[a.state];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** Only a UUID is ever looked up; any other detail path is not found without asking the API. */
export function isApplicationId(v: unknown): v is string {
  return typeof v === 'string' && UUID.test(v);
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
