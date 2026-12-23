/**
 * Wording for the "Support access" page (T-512). Pure and shared with its tests, so the promises
 * the page makes about what support can and cannot see sit next to the scope list they describe.
 */
import {
  SUPPORT_SCOPES,
  type SupportActivityItem,
  type SupportGrant,
  type SupportScope,
} from '@autopilot/contracts';

export interface ScopeCopy {
  readonly label: string;
  readonly sees: string;
  readonly never: string;
}

/** From the design table in docs/design/T-512.md section 3.1. Keyed by the contract's scope list. */
export const SCOPE_COPY: Readonly<Record<SupportScope, ScopeCopy>> = {
  account: {
    label: 'Account',
    sees: 'When your account was created, your plan and billing status, feature flags, and the state of any export or deletion.',
    never: 'Email contents, sign-in tokens or provider ids.',
  },
  applications_summary: {
    label: 'Applications',
    sees: 'For each application: company, job title, ATS, state, lane, dates and the last error code.',
    never: 'Your answers, resume content, notes or form snapshots.',
  },
  inbox_summary: {
    label: 'Inbox sorting',
    sees: 'For each sorted message: category, ATS, received time and what was done to it.',
    never: 'Subjects, sender addresses, message text or snippets.',
  },
  agent_activity: {
    label: 'Agent activity',
    sees: 'What agents drafted or did: type, status, channel and times.',
    never: 'Draft text or recipients.',
  },
  profile_structure: {
    label: 'Profile outline',
    sees: 'Profile names, which sections are filled in, and counts of facts and answers.',
    never: 'Any fact text, answer value or self-ID field.',
  },
};

export const SCOPE_OPTIONS = SUPPORT_SCOPES.map((value) => ({ value, ...SCOPE_COPY[value] }));

export const DURATION_OPTIONS = [
  { value: '1h', label: '1 hour' },
  { value: '24h', label: '24 hours' },
  { value: '72h', label: '72 hours' },
] as const;

export type GrantStatus = 'active' | 'expired' | 'revoked';

export function grantStatus(grant: SupportGrant, now: Date): GrantStatus {
  if (grant.revokedAt !== null) return 'revoked';
  return new Date(grant.expiresAt) > now ? 'active' : 'expired';
}

export function scopeLabels(scopes: readonly string[]): string {
  return scopes
    .map((s) => (s in SCOPE_COPY ? SCOPE_COPY[s as SupportScope].label : 'Unknown'))
    .join(', ');
}

const ACTION_TEXT: Readonly<Record<string, string>> = {
  'support.grant.create': 'You allowed support access',
  'support.grant.revoke': 'You ended support access',
  'support.data.view': 'Support looked at',
  'support.sessions.revoke': 'Support signed your devices out',
  'support.billing.allow_card': 'Support allowed your card to pay for this account',
  'support.outbox.requeue': 'Support retried a background task for your account',
  'breakglass.use': 'Emergency access touched your data',
};

/** One line of the history, never with a staff email (the API sends a short label). */
export function describeActivity(item: SupportActivityItem): string {
  const base = ACTION_TEXT[item.action] ?? 'Support activity';
  const scope =
    item.action === 'support.data.view' && item.scope !== null && item.scope in SCOPE_COPY
      ? ` your ${SCOPE_COPY[item.scope as SupportScope].label.toLowerCase()}`
      : '';
  const who = item.agent === null ? '' : ` (${item.agent})`;
  return `${base}${scope}${who}`;
}

export const FAILURE_TEXT = {
  signed_out: 'Your session has ended. Sign in again.',
  step_up_required: 'Confirm it is you with a code first.',
  enroll_factor: 'Add an authenticator app to your account first, then try again.',
  limit_reached: 'You already have three active access grants. End one first.',
  invalid: 'That did not work. Check the details and try again.',
  not_found: 'That grant no longer exists.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
} as const;
