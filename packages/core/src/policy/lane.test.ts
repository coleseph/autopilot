/**
 * T-310 AC 1 and AC 2. Exhaustive table tests (every rule on its own, from an input that is Auto)
 * plus property-based tests over generated inputs: the Auto invariant, monotonicity, rule order
 * and fail-closed behaviour on invalid input (S1).
 */
import type { LanePolicyInput } from '@autopilot/contracts';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  AUTO_ATS,
  AUTO_MIN_CONFIDENCE,
  CHALLENGE_COOLDOWN_DAYS,
  LANE_POLICY_VERSION,
  LANE_REASON_CODES,
  classifyLane,
  laneAtLeast,
  type LaneReasonCode,
} from './lane.js';

const AUTO: LanePolicyInput = {
  stage: 'draft',
  ats: { kind: 'greenhouse', adapterReady: true },
  accountRequired: false,
  assessmentRequired: false,
  form: {
    known: true,
    unknownRequiredFields: 0,
    untrustedRequiredFields: 0,
    minRequiredConfidence: 0.99,
  },
  riskyIntents: [{ intent: 'work_authorization.us', confirmed: true }],
  knockoutUnknowns: 0,
  daysSinceChallenge: null,
  companyConfirmed: true,
  autonomy: 'auto',
  autoAvailable: true,
  autoConfirmed: true,
  autoCapRemaining: 3,
  fit: { score: 82, threshold: 70 },
};

const codes = (i: unknown) => classifyLane(i).reasons.map((r) => r.code);

describe('lane policy: table (AC 1)', () => {
  it('is Auto with no reasons when every rule passes', () => {
    expect(classifyLane(AUTO)).toEqual({ lane: 'auto', reasons: [], policyVersion: 'lane-v1' });
  });

  // One row per rule: the smallest change from AUTO that trips exactly that rule.
  const table: [LaneReasonCode, 'manual' | 'one_tap', LanePolicyInput][] = [
    ['account_required', 'manual', { ...AUTO, accountRequired: true }],
    ['ats_manual_only', 'manual', { ...AUTO, ats: { kind: 'workday', adapterReady: false } }],
    ['ats_unsupported', 'manual', { ...AUTO, ats: { kind: 'greenhouse', adapterReady: false } }],
    ['assessment_required', 'manual', { ...AUTO, assessmentRequired: true }],
    ['form_unknown', 'manual', { ...AUTO, form: { ...AUTO.form, known: false } }],
    [
      'form_not_checked',
      'one_tap',
      { ...AUTO, stage: 'match', form: { ...AUTO.form, known: false } },
    ],
    [
      'unknown_required_fields',
      'manual',
      { ...AUTO, form: { ...AUTO.form, unknownRequiredFields: 2 } },
    ],
    [
      'risky_unanswered',
      'manual',
      { ...AUTO, riskyIntents: [{ intent: 'sponsorship.required', confirmed: false }] },
    ],
    ['profile_manual', 'manual', { ...AUTO, autonomy: 'manual' }],
    ['knockout_unanswered', 'one_tap', { ...AUTO, knockoutUnknowns: 1 }],
    ['profile_one_tap', 'one_tap', { ...AUTO, autonomy: 'one_tap' }],
    ['auto_unavailable', 'one_tap', { ...AUTO, autoAvailable: false }],
    ['auto_not_confirmed', 'one_tap', { ...AUTO, autoConfirmed: false }],
    ['ats_not_auto', 'one_tap', { ...AUTO, ats: { kind: 'bamboohr', adapterReady: true } }],
    // T-754 D2: the person sends on these systems, even with a ready adapter.
    ['person_sends', 'manual', { ...AUTO, ats: { kind: 'smartrecruiters', adapterReady: true } }],
    [
      'mapping_unconfirmed',
      'one_tap',
      { ...AUTO, form: { ...AUTO.form, untrustedRequiredFields: 1 } },
    ],
    [
      'low_confidence',
      'one_tap',
      { ...AUTO, form: { ...AUTO.form, minRequiredConfidence: 0.949 } },
    ],
    ['company_unconfirmed', 'one_tap', { ...AUTO, companyConfirmed: false }],
    ['recent_challenge', 'one_tap', { ...AUTO, daysSinceChallenge: 29 }],
    ['auto_cap_reached', 'one_tap', { ...AUTO, autoCapRemaining: 0 }],
    ['fit_unscored', 'one_tap', { ...AUTO, fit: { score: null, threshold: 70 } }],
    ['fit_below_threshold', 'one_tap', { ...AUTO, fit: { score: 69.9, threshold: 70 } }],
  ];

  it('covers every reason code except the fail-closed one', () => {
    expect(new Set(table.map(([c]) => c))).toEqual(
      new Set(LANE_REASON_CODES.filter((c) => c !== 'policy_input_invalid')),
    );
  });

  it.each(table)('%s alone places the job in %s', (code, lane, input) => {
    const d = classifyLane(input);
    expect(d.lane).toBe(lane);
    // A Manual-only ATS is, necessarily, also not an Auto ATS.
    const also = code === 'ats_manual_only' || code === 'person_sends' ? ['ats_not_auto'] : [];
    // T-754: the three manual-only systems are person-sends systems too, and that rule is first.
    const first = code === 'ats_manual_only' ? ['person_sends'] : [];
    expect(d.reasons.map((r) => r.code)).toEqual([...first, code, ...also]);
    expect(d.reasons[0]?.message).toMatch(lane === 'manual' ? /^Manual/ : /^One-tap/);
  });

  it('holds the boundaries exactly', () => {
    const at = (patch: Partial<LanePolicyInput>) => classifyLane({ ...AUTO, ...patch }).lane;
    expect(at({ form: { ...AUTO.form, minRequiredConfidence: AUTO_MIN_CONFIDENCE } })).toBe('auto');
    expect(at({ form: { ...AUTO.form, minRequiredConfidence: null } })).toBe('auto');
    expect(at({ daysSinceChallenge: CHALLENGE_COOLDOWN_DAYS })).toBe('auto');
    expect(at({ daysSinceChallenge: 0 })).toBe('one_tap');
    expect(at({ fit: { score: 70, threshold: 70 } })).toBe('auto');
    expect(at({ autoCapRemaining: 1 })).toBe('auto');
    expect(at({ riskyIntents: [] })).toBe('auto');
    for (const kind of AUTO_ATS) expect(at({ ats: { kind, adapterReady: true } })).toBe('auto');
    expect(at({ ats: { kind: null, adapterReady: true } })).toBe('manual');
    // The same unread form: provisional One-tap when matching, Manual from drafting on.
    const unread = { ...AUTO.form, known: false };
    expect(at({ stage: 'match', form: unread })).toBe('one_tap');
    expect(at({ stage: 'draft', form: unread })).toBe('manual');
    expect(at({ stage: 'submit', form: unread })).toBe('manual');
  });

  it('reports every failing rule in rule order, and the lowest lane decides', () => {
    const d = classifyLane({
      ...AUTO,
      autonomy: 'one_tap',
      autoCapRemaining: 0,
      riskyIntents: [
        { intent: 'sponsorship.required', confirmed: false },
        { intent: 'eeo.gender', confirmed: false },
        { intent: 'eeo.gender', confirmed: false },
      ],
    });
    expect(d.lane).toBe('manual');
    expect(d.reasons.map((r) => r.code)).toEqual([
      'risky_unanswered',
      'profile_one_tap',
      'auto_cap_reached',
    ]);
    expect(d.reasons[0]?.message).toBe(
      'Manual until answered: confirm your answer to eeo.gender, sponsorship.required.',
    );
  });
});

describe('lane policy: fail closed (S1)', () => {
  const invalid: [string, unknown][] = [
    ['null', null],
    ['undefined', undefined],
    ['a string', 'auto'],
    ['an empty object', {}],
    ['a missing field', { ...AUTO, fit: undefined }],
    ['an extra field', { ...AUTO, forceAuto: true }],
    ['NaN fit', { ...AUTO, fit: { score: Number.NaN, threshold: 70 } }],
    ['confidence above 1', { ...AUTO, form: { ...AUTO.form, minRequiredConfidence: 1.5 } }],
    ['negative cap', { ...AUTO, autoCapRemaining: -1 }],
    ['an unknown autonomy', { ...AUTO, autonomy: 'yolo' }],
    ['an intent key with spaces', { ...AUTO, riskyIntents: [{ intent: 'a b', confirmed: true }] }],
  ];
  it.each(invalid)('%s is Manual with policy_input_invalid', (_name, input) => {
    expect(classifyLane(input)).toEqual({
      lane: 'manual',
      reasons: [expect.objectContaining({ code: 'policy_input_invalid', lane: 'manual' })],
      policyVersion: LANE_POLICY_VERSION,
    });
  });

  it('is Manual when reading the input throws', () => {
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('boom');
        },
        ownKeys() {
          throw new Error('boom');
        },
      },
    );
    expect(classifyLane(hostile).lane).toBe('manual');
  });
});

// ---- Property-based (fast-check) ----

const arbRandom: fc.Arbitrary<LanePolicyInput> = fc.record({
  stage: fc.constantFrom('match', 'draft', 'submit'),
  ats: fc.record({
    kind: fc.oneof(
      fc.constantFrom('greenhouse', 'lever', 'ashby', 'workday', 'icims', 'taleo', 'workable'),
      fc.constant(null),
    ),
    adapterReady: fc.boolean(),
  }),
  accountRequired: fc.boolean(),
  assessmentRequired: fc.boolean(),
  form: fc.record({
    known: fc.boolean(),
    unknownRequiredFields: fc.integer({ min: 0, max: 5 }),
    untrustedRequiredFields: fc.integer({ min: 0, max: 3 }),
    minRequiredConfidence: fc.option(fc.double({ min: 0, max: 1, noNaN: true }), { nil: null }),
  }),
  riskyIntents: fc.array(
    fc.record({
      intent: fc.constantFrom('sponsorship.required', 'work_authorization.us', 'eeo.gender'),
      confirmed: fc.boolean(),
    }),
    { maxLength: 4 },
  ),
  knockoutUnknowns: fc.integer({ min: 0, max: 3 }),
  daysSinceChallenge: fc.option(fc.integer({ min: 0, max: 90 }), { nil: null }),
  companyConfirmed: fc.boolean(),
  autonomy: fc.constantFrom('manual', 'one_tap', 'auto'),
  autoAvailable: fc.boolean(),
  autoConfirmed: fc.boolean(),
  autoCapRemaining: fc.integer({ min: 0, max: 5 }),
  fit: fc.record({
    score: fc.option(fc.double({ min: 0, max: 100, noNaN: true }), { nil: null }),
    threshold: fc.double({ min: 50, max: 100, noNaN: true }),
  }),
});

/** Mostly the Auto baseline, each field replaced by a random value one time in four. */
const nearAuto: fc.Arbitrary<LanePolicyInput> = arbRandom.chain((r) =>
  fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }).map((flags) => {
    const keys = Object.keys(AUTO) as (keyof LanePolicyInput)[];
    const out: Record<string, unknown> = { ...AUTO };
    keys.forEach((k, n) => {
      if (flags[n] === true && flags[(n + 1) % keys.length] === true) out[k] = r[k];
    });
    return out as LanePolicyInput;
  }),
);

const arbInput = fc.oneof(arbRandom, nearAuto);

const RUNS = { numRuns: 5_000, seed: 310 };

describe('lane policy: properties', () => {
  it('Auto implies every Auto condition holds (AC 2 among them)', async () => {
    await fc.assert(
      fc.property(arbInput, (i) => {
        if (classifyLane(i).lane !== 'auto') return;
        expect(i.riskyIntents.every((r) => r.confirmed)).toBe(true);
        // An unread form is never Auto, at any stage.
        expect(i.form.known && i.form.unknownRequiredFields === 0).toBe(true);
        // AB-16: a mapping nobody confirmed never submits on its own, however confident.
        expect(i.form.untrustedRequiredFields).toBe(0);
        expect(i.form.minRequiredConfidence ?? 1).toBeGreaterThanOrEqual(AUTO_MIN_CONFIDENCE);
        expect(i.accountRequired || i.assessmentRequired).toBe(false);
        expect(i.ats.kind !== null && AUTO_ATS.has(i.ats.kind) && i.ats.adapterReady).toBe(true);
        expect(i.autonomy).toBe('auto');
        expect(i.autoAvailable && i.autoConfirmed && i.autoCapRemaining > 0).toBe(true);
        expect(i.knockoutUnknowns).toBe(0);
        expect(i.daysSinceChallenge === null || i.daysSinceChallenge >= 30).toBe(true);
        expect(i.fit.score).not.toBeNull();
        expect(i.fit.score ?? 0).toBeGreaterThanOrEqual(i.fit.threshold);
      }),
      RUNS,
    );
  });

  it('AC 2: any unconfirmed risky intent is never Auto, and is Manual', async () => {
    await fc.assert(
      fc.property(arbInput, fc.constantFrom('sponsorship.required', 'eeo.gender'), (i, intent) => {
        const withOpen = { ...i, riskyIntents: [...i.riskyIntents, { intent, confirmed: false }] };
        expect(classifyLane(withOpen).lane).toBe('manual');
      }),
      RUNS,
    );
  });

  it('has reasons exactly when not Auto, and the lane is the lowest reason lane', async () => {
    await fc.assert(
      fc.property(arbInput, (i) => {
        const d = classifyLane(i);
        expect(d.reasons.length === 0).toBe(d.lane === 'auto');
        if (d.reasons.length > 0) {
          expect(d.reasons[0]?.lane).toBe(d.lane);
          for (const r of d.reasons) expect(laneAtLeast(r.lane, d.lane)).toBe(true);
          // Rule order: no One-tap reason before a Manual one.
          const lanes = d.reasons.map((r) => r.lane);
          expect(lanes).toEqual([...lanes].sort((a, b) => (a === b ? 0 : a === 'manual' ? -1 : 1)));
        }
        expect(d.policyVersion).toBe(LANE_POLICY_VERSION);
      }),
      RUNS,
    );
  });

  it('is deterministic and never fails closed on valid input', async () => {
    await fc.assert(
      fc.property(arbInput, (i) => {
        const a = classifyLane(i);
        expect(classifyLane(structuredClone(i))).toEqual(a);
        expect(codes(i)).not.toContain('policy_input_invalid');
      }),
      RUNS,
    );
  });

  it('is monotone: making any input worse never raises the lane', async () => {
    const worsen: ((i: LanePolicyInput) => LanePolicyInput)[] = [
      (i) => ({ ...i, accountRequired: true }),
      (i) => ({ ...i, assessmentRequired: true }),
      (i) => ({ ...i, ats: { ...i.ats, adapterReady: false } }),
      (i) => ({ ...i, form: { ...i.form, known: false } }),
      (i) => ({
        ...i,
        form: { ...i.form, unknownRequiredFields: i.form.unknownRequiredFields + 1 },
      }),
      (i) => ({
        ...i,
        form: { ...i.form, untrustedRequiredFields: i.form.untrustedRequiredFields + 1 },
      }),
      (i) => ({
        ...i,
        form: { ...i.form, minRequiredConfidence: (i.form.minRequiredConfidence ?? 1) / 2 },
      }),
      (i) => ({ ...i, riskyIntents: i.riskyIntents.map((r) => ({ ...r, confirmed: false })) }),
      (i) => ({ ...i, knockoutUnknowns: i.knockoutUnknowns + 1 }),
      (i) => ({ ...i, daysSinceChallenge: 0 }),
      (i) => ({ ...i, autonomy: i.autonomy === 'auto' ? 'one_tap' : 'manual' }),
      (i) => ({ ...i, autoAvailable: false }),
      (i) => ({ ...i, autoConfirmed: false }),
      (i) => ({ ...i, autoCapRemaining: 0 }),
      (i) => ({ ...i, fit: { ...i.fit, score: i.fit.score === null ? null : i.fit.score / 2 } }),
    ];
    await fc.assert(
      fc.property(arbInput, fc.integer({ min: 0, max: worsen.length - 1 }), (i, k) => {
        const f = worsen[k];
        if (f === undefined) return;
        const before = classifyLane(i).lane;
        const after = classifyLane(f(i)).lane;
        expect(laneAtLeast(before, after)).toBe(true);
      }),
      RUNS,
    );
  });

  it('fails closed on arbitrary junk', async () => {
    await fc.assert(
      fc.property(fc.anything(), (x) => {
        expect(['manual', 'one_tap', 'auto']).toContain(classifyLane(x).lane);
        if (classifyLane(x).lane === 'auto') {
          // Only a fully valid input can be Auto.
          expect(codes(x)).toEqual([]);
        }
      }),
      { numRuns: 2_000, seed: 310 },
    );
  });
});

describe('exact reasons and messages (T-816 mutants)', () => {
  const codes = (i: unknown) => classifyLane(i).reasons.map((r) => r.code);
  const msg = (i: LanePolicyInput, code: LaneReasonCode) =>
    classifyLane(i).reasons.find((r) => r.code === code)?.message;

  it.each(['workday', 'icims', 'taleo'])(
    '%s is manual only, and the person sends there',
    (kind) => {
      expect(codes({ ...AUTO, ats: { kind, adapterReady: false } })).toEqual([
        'person_sends',
        'ats_manual_only',
        'ats_not_auto',
      ]);
      expect(msg({ ...AUTO, ats: { kind, adapterReady: false } }, 'ats_manual_only')).toBe(
        `Manual: ${kind} applications are done by hand.`,
      );
    },
  );

  it('spells counts in the singular and the plural', () => {
    const f = (n: number) => ({ ...AUTO, form: { ...AUTO.form, unknownRequiredFields: n } });
    expect(msg(f(1), 'unknown_required_fields')).toBe(
      'Manual until answered: 1 required question needs your answer.',
    );
    expect(msg(f(2), 'unknown_required_fields')).toBe(
      'Manual until answered: 2 required questions need your answer.',
    );
    expect(msg({ ...AUTO, knockoutUnknowns: 1 }, 'knockout_unanswered')).toBe(
      'One-tap: 1 eligibility question for you to check.',
    );
    expect(msg({ ...AUTO, knockoutUnknowns: 3 }, 'knockout_unanswered')).toBe(
      'One-tap: 3 eligibility questions for you to check.',
    );
    expect(msg({ ...AUTO, daysSinceChallenge: 1 }, 'recent_challenge')).toBe(
      'One-tap: this board showed a verification check 1 day ago.',
    );
    expect(msg({ ...AUTO, daysSinceChallenge: 4 }, 'recent_challenge')).toBe(
      'One-tap: this board showed a verification check 4 days ago.',
    );
  });

  it('fails closed with its own message', () => {
    expect(classifyLane({ nope: true }).reasons).toEqual([
      {
        code: 'policy_input_invalid',
        lane: 'manual',
        message: 'Manual: we could not check this application safely.',
      },
    ]);
  });

  it('laneAtLeast orders every pair', () => {
    const lanes = ['manual', 'one_tap', 'auto'] as const;
    for (const [ai, a] of lanes.entries())
      for (const [bi, b] of lanes.entries()) expect(laneAtLeast(a, b)).toBe(ai >= bi);
  });
});

describe('Workday stays with the person (T-973)', () => {
  it('T-973 AC 3: a Workday job is Manual whatever else is true, adapter or not', async () => {
    await fc.assert(
      fc.property(arbRandom, fc.boolean(), (input, adapterReady) => {
        const out = classifyLane({ ...input, ats: { kind: 'workday', adapterReady } });
        expect(out.lane).toBe('manual');
        expect(out.reasons.map((r) => r.code)).toContain('ats_manual_only');
      }),
    );
    // Even from the input where every other rule passes.
    expect(classifyLane({ ...AUTO, ats: { kind: 'workday', adapterReady: true } }).lane).toBe(
      'manual',
    );
  });
});
