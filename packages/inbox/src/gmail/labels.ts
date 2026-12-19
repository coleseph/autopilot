/**
 * What a triage action does to a message's labels (T-504). Pure, so the safety rules are unit
 * tested on their own: mail is only labelled or archived (never deleted or trashed); verification
 * codes are never touched (TM-INB-05); interview, assessment and recruiter mail never leaves the
 * inbox (TM-INB-03), even if a caller passes label_archive for it.
 */
import type { EmailCategory } from '@autopilot/llm-gateway';
import type { EmailAction } from '../classifier/policy.js';

export const LABEL_PREFIX = 'Autopilot';

export const CATEGORY_LABELS: Readonly<Record<EmailCategory, string | null>> = {
  interview_scheduling: `${LABEL_PREFIX}/Interview`,
  assessment_action: `${LABEL_PREFIX}/Assessment`,
  rejection: `${LABEL_PREFIX}/Rejection`,
  auto_ack: `${LABEL_PREFIX}/Application received`,
  recruiter_outreach: `${LABEL_PREFIX}/Recruiter`,
  verification_code: null,
  other: null,
};

/** The only categories that may ever leave the inbox. */
const ARCHIVABLE: ReadonlySet<EmailCategory> = new Set(['rejection', 'auto_ack']);

export interface LabelChange {
  readonly add: readonly string[];
  readonly remove: readonly string[];
  /** The action actually planned after the safety rules (may be weaker than requested). */
  readonly action: EmailAction;
}

export const NO_CHANGE: LabelChange = { add: [], remove: [], action: 'none' };

export function planLabelChange(
  category: EmailCategory,
  requested: EmailAction,
  labelId: string | null,
  current: readonly string[],
): LabelChange {
  if (requested === 'none' || CATEGORY_LABELS[category] === null || labelId === null)
    return NO_CHANGE;
  const add = current.includes(labelId) ? [] : [labelId];
  const archive =
    requested === 'label_archive' && ARCHIVABLE.has(category) && current.includes('INBOX');
  const action: EmailAction = archive ? 'label_archive' : 'label';
  return { add, remove: archive ? ['INBOX'] : [], action };
}

/** Labels to restore an undone change: re-add what we removed, remove what we added. */
export function undoChange(
  before: readonly string[],
  after: readonly string[],
): { add: string[]; remove: string[] } {
  return {
    add: before.filter((l) => !after.includes(l)),
    remove: after.filter((l) => !before.includes(l)),
  };
}

export function applyChange(current: readonly string[], change: LabelChange): string[] {
  return [...current.filter((l) => !change.remove.includes(l)), ...change.add];
}
