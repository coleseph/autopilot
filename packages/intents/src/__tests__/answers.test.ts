/** T-205 AC 2 (risky intents resolve only to stored user answers) and AC 3 (unknown -> needs-you). */
import { describe, expect, it } from 'vitest';
import { needsYouForMatch, needsYouForResolution, resolveIntentAnswer } from '../answers.js';
import { TAXONOMY, intentByKey } from '../taxonomy/index.js';

const everything = {
  account: { ref: 'acct' },
  profileOverride: { ref: 'ovr', confirmedAt: null, source: 'composed' as const },
  userAnswer: { ref: 'ans', confirmedAt: null, source: 'composed' as const },
  packAnswer: { ref: 'pack' },
  canCompose: true,
};

describe('answer policy', () => {
  const risky = TAXONOMY.filter((d) => d.risk === 'risky');

  it.each(risky.filter((d) => d.rule !== 'account_only').map((d) => [d.key, d]))(
    '%s never resolves to a pack, composition or unconfirmed answer',
    (_, def) => {
      const r = resolveIntentAnswer(def, { ...everything, account: undefined } as never);
      expect(r).toEqual({ kind: 'needs_you', reason: 'risky_unconfirmed' });
    },
  );

  it.each(risky.filter((d) => d.rule !== 'account_only').map((d) => [d.key, d]))(
    '%s resolves to a user-typed, confirmed answer',
    (_, def) => {
      const confirmed = { ref: 'ans', confirmedAt: new Date(), source: 'user' as const };
      const r = resolveIntentAnswer(def, {
        userAnswer: confirmed,
        packAnswer: { ref: 'p' },
        canCompose: true,
      });
      expect(r).toEqual({ kind: 'user_answer', ref: 'ans' });
    },
  );

  it.each(risky.filter((d) => d.rule === 'account_only').map((d) => [d.key, d]))(
    '%s uses only the account value, else needs-you',
    (_, def) => {
      expect(resolveIntentAnswer(def, everything)).toEqual({ kind: 'account', ref: 'acct' });
      const rest = { ...everything, account: undefined };
      expect(resolveIntentAnswer(def, rest as never)).toEqual({
        kind: 'needs_you',
        reason: 'missing_account_value',
      });
    },
  );

  it.each(TAXONOMY.filter((d) => d.reuse === 'per_company').map((d) => [d.key, d]))(
    '%s is company-specific and always asked',
    (_, def) => {
      const confirmed = { ref: 'ans', confirmedAt: new Date(), source: 'user' as const };
      expect(resolveIntentAnswer(def, { ...everything, userAnswer: confirmed })).toEqual({
        kind: 'needs_you',
        reason: 'per_company',
      });
    },
  );

  it('a standard intent can use a pack answer', () => {
    const def = intentByKey('how_did_you_hear');
    expect(
      def && resolveIntentAnswer(def, { packAnswer: { ref: 'p' }, canCompose: false }),
    ).toEqual({
      kind: 'pack',
      ref: 'p',
    });
  });
});

describe('needs-you items', () => {
  const site = {
    applicationId: '00000000-0000-4000-8000-000000000001',
    ats: 'greenhouse',
    questionText: 'Favourite data structure?',
  };

  it('every unknown match produces an unknown_question item', () => {
    const item = needsYouForMatch(site, { kind: 'unknown', reason: 'no_model', normalized: 'x' });
    expect(item).toEqual({
      applicationId: site.applicationId,
      kind: 'unknown_question',
      reason: 'no_model',
      questionText: site.questionText,
      context: { ats: 'greenhouse', intent: null, method: null },
    });
  });

  it('a matched question produces none', () => {
    const m = {
      kind: 'matched',
      intent: 'email',
      confidence: 0.99,
      method: 'lexicon',
      normalized: 'email',
    } as const;
    expect(needsYouForMatch(site, m)).toBeNull();
    expect(needsYouForResolution(site, m, { kind: 'account', ref: 'a' })).toBeNull();
  });

  it('a matched intent the user still has to answer produces answer_needed', () => {
    const m = {
      kind: 'matched',
      intent: 'eeo_race',
      confidence: 0.99,
      method: 'lexicon',
      normalized: 'race',
    } as const;
    const item = needsYouForResolution(site, m, {
      kind: 'needs_you',
      reason: 'missing_account_value',
    });
    expect(item).toMatchObject({
      kind: 'answer_needed',
      reason: 'missing_account_value',
      context: { intent: 'eeo_race' },
    });
  });
});
