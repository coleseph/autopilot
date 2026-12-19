import { describe, expect, it } from 'vitest';
import {
  AUTO_DAILY_CAP,
  autoCapRemaining,
  matchStageLaneInput,
  submitStageLaneInput,
  type ProfileLaneContext,
} from './inputs.js';
import { classifyLane } from './lane.js';

const profile = (over: Partial<ProfileLaneContext> = {}): ProfileLaneContext => ({
  settings: { autonomy: 'auto', dailyCap: 10, weeklyCap: 50, fitThreshold: 70 },
  autoConfirmedOnProfile: true,
  autoSubmittedToday: 0,
  autoAvailable: true,
  ...over,
});
const job = { ats: 'greenhouse', adapterReady: true, daysSinceChallenge: null };

describe('lane inputs (T-310 part 2)', () => {
  it('caps Auto at the ADR default or the lower profile cap, never below zero', () => {
    expect(autoCapRemaining(profile())).toBe(AUTO_DAILY_CAP);
    expect(autoCapRemaining(profile({ settings: { ...profile().settings, dailyCap: 2 } }))).toBe(2);
    expect(autoCapRemaining(profile({ autoSubmittedToday: 9 }))).toBe(0);
  });

  it('counts Auto as confirmed only when the profile itself is set to Auto', () => {
    const inherited = matchStageLaneInput(profile({ autoConfirmedOnProfile: false }), job, {
      score: 90,
      knockoutUnknowns: 0,
    });
    expect(inherited.autoConfirmed).toBe(false);
    expect(classifyLane(inherited).reasons.map((r) => r.code)).toContain('auto_not_confirmed');
  });

  it('never yields Auto at the match stage, even when everything else holds', () => {
    const d = classifyLane(matchStageLaneInput(profile(), job, { score: 90, knockoutUnknowns: 0 }));
    expect(d).toMatchObject({ lane: 'one_tap', reasons: [{ code: 'form_not_checked' }] });
  });

  it('builds input the policy accepts (never the fail-closed reason)', () => {
    const d = classifyLane(
      matchStageLaneInput(
        profile(),
        { ats: null, adapterReady: false, daysSinceChallenge: 3 },
        {
          score: 0,
          knockoutUnknowns: 2,
        },
      ),
    );
    expect(d.lane).toBe('manual');
    expect(d.reasons.map((r) => r.code)).not.toContain('policy_input_invalid');
  });
});

describe('submitStageLaneInput (T-409)', () => {
  const base = {
    settings: { autonomy: 'auto', dailyCap: 5, weeklyCap: 25, fitThreshold: 50 },
    autoConfirmedOnProfile: true,
    autoSubmittedToday: 0,
    autoAvailable: true,
  } as const;
  const job = { ats: 'greenhouse', adapterReady: true, daysSinceChallenge: null } as const;
  const facts = {
    form: { unknownRequiredFields: 0, untrustedRequiredFields: 0, minRequiredConfidence: null },
    riskyIntents: [],
    knockoutUnknowns: 0,
    fitScore: 90,
  };

  it('is Auto when every fact is clean', () => {
    expect(classifyLane(submitStageLaneInput(base, job, facts)).lane).toBe('auto');
  });

  it.each([
    ['the cap is spent', { ...base, autoSubmittedToday: 5 }, job, facts],
    ['Auto is unavailable', { ...base, autoAvailable: false }, job, facts],
    ['a challenge was recent', base, { ...job, daysSinceChallenge: 3 }, facts],
    [
      'a mapping is untrusted',
      base,
      job,
      { ...facts, form: { ...facts.form, untrustedRequiredFields: 1 } },
    ],
    [
      'a risky answer is open',
      base,
      job,
      { ...facts, riskyIntents: [{ intent: 'salary', confirmed: false }] },
    ],
    ['the fit fell below the threshold', base, job, { ...facts, fitScore: 10 }],
    ['the fit is gone', base, job, { ...facts, fitScore: null }],
  ] as const)('is not Auto when %s', (_n, p, j, f) => {
    expect(classifyLane(submitStageLaneInput(p as never, j as never, f as never)).lane).not.toBe(
      'auto',
    );
  });
});
