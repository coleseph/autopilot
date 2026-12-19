import { describe, expect, it } from 'vitest';
import { INHERITANCE_SEED } from './inheritance-seed.js';
import {
  resolveForProfile,
  type AnswerSource,
  type IntentInfo,
  type IntentRule,
  type ResolverInput,
  type RiskClass,
  type StoredAnswer,
} from './resolve.js';

const T = new Date('2026-12-01T00:00:00Z');
const ans = (ref: string, confirmed = true, source: AnswerSource = 'user'): StoredAnswer => ({
  ref,
  confirmedAt: confirmed ? T : null,
  source,
});
const intent = (
  rule: IntentRule,
  risk: RiskClass,
  sensitivity: IntentInfo['sensitivity'] = 'S1',
): IntentInfo => ({
  key: 'k',
  rule,
  risk,
  sensitivity,
});
const base = (i: IntentInfo, extra: Partial<ResolverInput> = {}): ResolverInput => ({
  intent: i,
  canCompose: false,
  ...extra,
});

describe('resolveForProfile', () => {
  it('account_only intent ignores profile override and pack (every S3 intent in the seed)', () => {
    for (const i of INHERITANCE_SEED.filter((s) => s.rule === 'account_only')) {
      const withAccount = resolveForProfile(
        base(i, {
          account: { ref: 'acct' },
          profileOverride: ans('ovr'),
          userAnswer: ans('usr'),
          packAnswer: { ref: 'pack' },
          canCompose: true,
        }),
      );
      expect(withAccount).toEqual({ kind: 'account', ref: 'acct' });
      const without = resolveForProfile(
        base(i, { profileOverride: ans('ovr'), packAnswer: { ref: 'pack' }, canCompose: true }),
      );
      expect(without).toEqual({ kind: 'needs_you', reason: 'missing_account_value' });
    }
  });

  it('profile_overridable: override beats user answer', () => {
    const r = resolveForProfile(
      base(intent('profile_overridable', 'standard'), {
        profileOverride: ans('ovr', false),
        userAnswer: ans('usr'),
      }),
    );
    expect(r).toEqual({ kind: 'profile_override', ref: 'ovr' });
  });

  it('profile_overridable risky: unconfirmed override falls through to confirmed user answer', () => {
    const r = resolveForProfile(
      base(intent('profile_overridable', 'risky'), {
        profileOverride: ans('ovr', false),
        userAnswer: ans('usr'),
      }),
    );
    expect(r).toEqual({ kind: 'user_answer', ref: 'usr' });
  });

  it('user_only: override row is ignored', () => {
    const r = resolveForProfile(
      base(intent('user_only', 'standard'), {
        profileOverride: ans('ovr'),
        userAnswer: ans('usr'),
      }),
    );
    expect(r).toEqual({ kind: 'user_answer', ref: 'usr' });
  });

  it('risky intent never resolves to pack or compose', () => {
    const r = resolveForProfile(
      base(intent('user_only', 'risky'), { packAnswer: { ref: 'p' }, canCompose: true }),
    );
    expect(r).toEqual({ kind: 'needs_you', reason: 'risky_unconfirmed' });
  });

  it('risky intent rejects a user answer whose source is pack or composed, or that is unconfirmed', () => {
    for (const source of ['pack', 'composed'] as const) {
      expect(
        resolveForProfile(
          base(intent('user_only', 'risky'), { userAnswer: ans('u', true, source) }),
        ),
      ).toEqual({ kind: 'needs_you', reason: 'risky_unconfirmed' });
    }
    expect(
      resolveForProfile(base(intent('user_only', 'risky'), { userAnswer: ans('u', false) })),
    ).toEqual({ kind: 'needs_you', reason: 'risky_unconfirmed' });
  });

  it('standard intent: pack, then compose, then needs_you', () => {
    const i = intent('user_only', 'standard');
    expect(resolveForProfile(base(i, { packAnswer: { ref: 'p' }, canCompose: true }))).toEqual({
      kind: 'pack',
      ref: 'p',
    });
    expect(resolveForProfile(base(i, { canCompose: true }))).toEqual({ kind: 'compose' });
    expect(resolveForProfile(base(i))).toEqual({ kind: 'needs_you', reason: 'unknown' });
  });

  it('S3 intent with no account answer is needs_you, never a default (ADR-0013)', () => {
    const s3 = INHERITANCE_SEED.filter((i) => i.sensitivity === 'S3');
    expect(s3.length).toBeGreaterThan(0);
    for (const i of s3) {
      expect(
        resolveForProfile(base(i, { packAnswer: { ref: 'decline' }, canCompose: true })),
      ).toEqual({
        kind: 'needs_you',
        reason: 'missing_account_value',
      });
    }
  });

  it('S3 intent misclassified as overridable still fails closed', () => {
    const r = resolveForProfile(
      base(intent('profile_overridable', 'risky', 'S3'), {
        profileOverride: ans('o'),
        userAnswer: ans('u'),
      }),
    );
    expect(r.kind).toBe('needs_you');
  });

  // Exhaustive: every (rule x risk x which rows exist) combination matches an independent oracle.
  it('table-driven: every rule x risk x row-existence combination (AC 1)', () => {
    const rules: IntentRule[] = ['account_only', 'profile_overridable', 'user_only'];
    const risks: RiskClass[] = ['standard', 'risky'];
    const bools = [false, true];
    let cases = 0;
    for (const rule of rules)
      for (const risk of risks)
        for (const hasAccount of bools)
          for (const ovr of [null, 'unconfirmed', 'confirmed'] as const)
            for (const usr of [null, 'unconfirmed', 'confirmed', 'composed'] as const)
              for (const hasPack of bools)
                for (const canCompose of bools) {
                  cases++;
                  const input = base(intent(rule, risk), {
                    ...(hasAccount ? { account: { ref: 'acct' } } : {}),
                    ...(ovr ? { profileOverride: ans('ovr', ovr === 'confirmed') } : {}),
                    ...(usr
                      ? {
                          userAnswer: ans(
                            'usr',
                            usr !== 'unconfirmed',
                            usr === 'composed' ? 'composed' : 'user',
                          ),
                        }
                      : {}),
                    ...(hasPack ? { packAnswer: { ref: 'pack' } } : {}),
                    canCompose,
                  });
                  expect(resolveForProfile(input)).toEqual(
                    oracle(rule, risk, hasAccount, ovr, usr, hasPack, canCompose),
                  );
                }
    expect(cases).toBe(3 * 2 * 2 * 3 * 4 * 2 * 2);
  });
});

/** Independent restatement of the precedence table in docs/design/T-202.md section 3. */
function oracle(
  rule: IntentRule,
  risk: RiskClass,
  hasAccount: boolean,
  ovr: null | 'unconfirmed' | 'confirmed',
  usr: null | 'unconfirmed' | 'confirmed' | 'composed',
  hasPack: boolean,
  canCompose: boolean,
) {
  if (rule === 'account_only')
    return hasAccount
      ? { kind: 'account', ref: 'acct' }
      : { kind: 'needs_you', reason: 'missing_account_value' };
  const risky = risk === 'risky';
  if (rule === 'profile_overridable' && ovr && (!risky || ovr === 'confirmed'))
    return { kind: 'profile_override', ref: 'ovr' };
  if (usr && (!risky || usr === 'confirmed')) return { kind: 'user_answer', ref: 'usr' };
  if (risky) return { kind: 'needs_you', reason: 'risky_unconfirmed' };
  if (hasPack) return { kind: 'pack', ref: 'pack' };
  if (canCompose) return { kind: 'compose' };
  return { kind: 'needs_you', reason: 'unknown' };
}
