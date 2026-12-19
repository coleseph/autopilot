/**
 * The single answer resolver (docs/design/T-202.md section 3). Pure: it returns references and kinds,
 * never values, so S3 decryption stays inside the fill-plan builder.
 */
export type IntentRule = 'account_only' | 'profile_overridable' | 'user_only';
export type RiskClass = 'standard' | 'risky';
export type Sensitivity = 'S0' | 'S1' | 'S2' | 'S3';
export type AnswerSource = 'user' | 'pack' | 'composed';

export interface IntentInfo {
  key: string;
  rule: IntentRule;
  risk: RiskClass;
  sensitivity: Sensitivity;
}

export interface StoredAnswer {
  ref: string;
  confirmedAt: Date | null;
  source: AnswerSource;
}

export interface ResolverInput {
  intent: IntentInfo;
  /** Account-level value reference for account_only intents (a users field or an account-level answer). */
  account?: { ref: string };
  profileOverride?: StoredAnswer;
  userAnswer?: StoredAnswer;
  packAnswer?: { ref: string };
  canCompose: boolean;
}

export type NeedsYouReason = 'missing_account_value' | 'risky_unconfirmed' | 'unknown';

export type Resolution =
  | { kind: 'account'; ref: string }
  | { kind: 'profile_override'; ref: string }
  | { kind: 'user_answer'; ref: string }
  | { kind: 'pack'; ref: string }
  | { kind: 'compose' }
  | { kind: 'needs_you'; reason: NeedsYouReason };

export function resolveForProfile(input: ResolverInput): Resolution {
  const { intent } = input;
  const risky = intent.risk === 'risky';

  // 1. Account-only: profile override and pack are never consulted, even if a row exists.
  if (intent.rule === 'account_only') {
    return input.account
      ? { kind: 'account', ref: input.account.ref }
      : { kind: 'needs_you', reason: 'missing_account_value' };
  }
  // S3 is always account-only (ADR-0013: no default, no inheritance). Fail closed on bad data.
  if (intent.sensitivity === 'S3') return { kind: 'needs_you', reason: 'missing_account_value' };

  // 2. Profile override.
  const override = input.profileOverride;
  if (intent.rule === 'profile_overridable' && override && (!risky || override.confirmedAt))
    return { kind: 'profile_override', ref: override.ref };

  // 3. Shared user answer (risky: must be confirmed and typed by the user).
  const user = input.userAnswer;
  if (user && (!risky || (user.confirmedAt && user.source === 'user')))
    return { kind: 'user_answer', ref: user.ref };

  // 4. Risky intents are never answered by packs or composition.
  if (risky) return { kind: 'needs_you', reason: 'risky_unconfirmed' };

  // 5-7.
  if (input.packAnswer) return { kind: 'pack', ref: input.packAnswer.ref };
  if (input.canCompose) return { kind: 'compose' };
  return { kind: 'needs_you', reason: 'unknown' };
}
