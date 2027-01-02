/**
 * When a fill switch closes itself (T-754 D16, docs/design/T-754.md). Pure and deterministic. The
 * `send.fill_health` job reads counts through the database and asks this rule. The rule can only
 * close a switch to `nobody` or leave it: no input opens or widens anything, and a closed switch
 * stays closed until staff reopen it.
 *
 * - The first block page, or the first application known to be tagged as made by a tool, closes.
 * - Opened for the owner: two visible checks after a fill close.
 * - Opened for everyone: in 24 hours, 3 different people met a visible check after a fill and that
 *   is 20% of the system's sessions; or in 7 days, 10% of at least 20 sessions. Counting people
 *   means one account cannot close a system for all; the slow rule catches a steady low rate.
 *
 * Counts that are not whole numbers of zero or more decide nothing (`invalid_counts`): the job
 * fails loudly and its alarm fires, and no false reason is written on the switch. A block page or a
 * tagged application still closes first, whatever the counts.
 */
export const FILL_OWNER_CHECKS = 2;
export const FILL_DAY_PEOPLE = 3;
export const FILL_DAY_SHARE = 0.2;
export const FILL_WEEK_SESSIONS = 20;
export const FILL_WEEK_SHARE = 0.1;

export interface FillHealthCounts {
  readonly audience: 'nobody' | 'owner' | 'everyone';
  readonly blocked: boolean;
  readonly tagged: boolean;
  /** Visible checks after a fill since the switch was last opened. */
  readonly checksSinceOpen: number;
  readonly daySessions: number;
  readonly dayCheckSessions: number;
  readonly dayCheckPeople: number;
  readonly weekSessions: number;
  readonly weekCheckSessions: number;
}

export type FillHealthCloseReason =
  'block_page' | 'tool_tagged' | 'checks_owner' | 'checks_everyone_day' | 'checks_everyone_week';

export type FillHealthDecision =
  | { readonly decision: 'keep' }
  | { readonly decision: 'invalid_counts' }
  | { readonly decision: 'close'; readonly reason: FillHealthCloseReason };

const KEEP: FillHealthDecision = { decision: 'keep' };
const close = (reason: FillHealthCloseReason): FillHealthDecision => ({
  decision: 'close',
  reason,
});
const count = (n: number): boolean => Number.isInteger(n) && n >= 0;

export function decideFillHealth(h: FillHealthCounts): FillHealthDecision {
  // A switch that is closed has nothing to close.
  if (h.audience === 'nobody') return KEEP;
  if (h.blocked) return close('block_page');
  if (h.tagged) return close('tool_tagged');
  const counts = [
    h.checksSinceOpen,
    h.daySessions,
    h.dayCheckSessions,
    h.dayCheckPeople,
    h.weekSessions,
    h.weekCheckSessions,
  ];
  if (!counts.every(count)) return { decision: 'invalid_counts' };
  if (h.audience === 'owner')
    return h.checksSinceOpen >= FILL_OWNER_CHECKS ? close('checks_owner') : KEEP;
  return decideForEveryone(h);
}

function decideForEveryone(h: FillHealthCounts): FillHealthDecision {
  const dayShare = h.daySessions > 0 && h.dayCheckSessions >= FILL_DAY_SHARE * h.daySessions;
  if (h.dayCheckPeople >= FILL_DAY_PEOPLE && dayShare) return close('checks_everyone_day');
  const weekShare = h.weekCheckSessions >= FILL_WEEK_SHARE * h.weekSessions;
  if (h.weekSessions >= FILL_WEEK_SESSIONS && weekShare) return close('checks_everyone_week');
  return KEEP;
}
