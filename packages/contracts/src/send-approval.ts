/**
 * One approval that covers later sends (T-955, docs/design/T-955.md). The text and the version are
 * generated from docs/security/register/send_approval.py (`send-approval.generated.ts`); this file adds
 * the scope shape and the rules every reader shares: when to ask again, and what counts as widening.
 */
import { z } from 'zod';
import { Id } from './common';
import { SEND_APPROVAL_TEXT, SEND_APPROVAL_VERSION } from './send-approval.generated';

export {
  SEND_APPROVAL_DIGEST,
  SEND_APPROVAL_TEXT,
  SEND_APPROVAL_VERSION,
} from './send-approval.generated';

/** The most applications a day one approval may allow (D5). The profile's own cap still applies. */
export const SEND_DAILY_MAX = 20;
export const SEND_DAILY_DEFAULT = 5;
export const SEND_MAX_PROFILES = 50;
export const SEND_MAX_EXCLUDED = 200;

/** The closed list of answer groups (design section 3); a test keeps it equal to the generated text. */
export const SendAnswerGroup = z.enum(['contact', 'history', 'eligibility', 'self_id', 'consents']);
export type SendAnswerGroup = z.infer<typeof SendAnswerGroup>;

/** Which client showed the text; recorded on the audit row. */
export const SendApprovalClient = z.enum(['web', 'ios', 'android']);
export type SendApprovalClient = z.infer<typeof SendApprovalClient>;

/** What the person agrees to: a closed list they can read back (D5). */
export const SendScope = z.strictObject({
  profileIds: z.array(Id).min(1).max(SEND_MAX_PROFILES),
  dailyLimit: z.number().int().min(1).max(SEND_DAILY_MAX),
  minFit: z.number().int().min(0).max(100),
  excludedCompanyIds: z.array(Id).max(SEND_MAX_EXCLUDED),
  answerGroups: z.array(SendAnswerGroup).max(SendAnswerGroup.options.length),
});
export type SendScope = z.infer<typeof SendScope>;

export const SendApprovalStatus = z.enum(['active', 'withdrawn']);
export type SendApprovalStatus = z.infer<typeof SendApprovalStatus>;

/** The row as the routes show it. The approval id is not shown; it only travels with sends. */
export const SendApprovalRecord = z.object({
  status: SendApprovalStatus,
  textVersion: z.number().int().min(1),
  scope: SendScope,
  grantedAt: z.iso.datetime(),
  changedAt: z.iso.datetime(),
  withdrawnAt: z.iso.datetime().nullable(),
});
export type SendApprovalRecord = z.infer<typeof SendApprovalRecord>;

/** The fixed text as the routes serve it: a plain copy of the generated constant. */
export const SendApprovalText = z.object({
  title: z.string(),
  intro: z.string(),
  labels: z.record(z.string(), z.string()),
  answerGroups: z.array(
    z.object({ key: SendAnswerGroup, default: z.boolean(), label: z.string() }),
  ),
  answersNote: z.string(),
  checked: z.string(),
  stopping: z.string(),
  pendingCounsel: z.boolean(),
});
export type SendApprovalText = z.infer<typeof SendApprovalText>;

export function currentSendApprovalText(): SendApprovalText {
  return SendApprovalText.parse(JSON.parse(JSON.stringify(SEND_APPROVAL_TEXT)));
}

/**
 * `ask` is true when the person has never decided, or the approval they gave was to older text (D4):
 * the client then shows the choice once. A withdrawn approval at the current version is a decision, so
 * it is false until the version moves. `active` is true when the approval covers sends at all: active
 * and at the current version.
 */
export function sendApprovalState(
  stored: { readonly status: SendApprovalStatus; readonly textVersion: number } | null,
  currentVersion: number = SEND_APPROVAL_VERSION,
): { ask: boolean; active: boolean } {
  if (stored === null) return { ask: true, active: false };
  const current = stored.textVersion >= currentVersion;
  return { ask: !current, active: current && stored.status === 'active' };
}
