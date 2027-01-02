/**
 * T-754: on a hiring system where the person sends, nothing of ours ever sends. Both lane policies
 * place every one of these systems with the person, even from an input that everything else would
 * send automatically and even if an adapter claimed to be ready.
 */
import {
  PERSON_SENDS_FORM_DOMAINS,
  PERSON_SENDS_SYSTEMS as FROM_CONTRACTS,
  personSendsSystemOfHost,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import {
  PERSON_SENDS_S3_KEYS,
  PERSON_SENDS_SYSTEMS,
  isPersonSendsSystem,
} from './hiring-systems.js';
import { AUTO_ATS, classifyLane } from './lane.js';
import { placeApplication } from './placement.js';
import { SENDABLE, with_ } from './test-helpers.js';

const V1_AUTO = {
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

describe('T-754 AC 1: the person-sends systems are a closed list we never send for', () => {
  it('is the one list, the same in contracts and core, and shares no system with automatic sending', () => {
    expect(PERSON_SENDS_SYSTEMS).toBe(FROM_CONTRACTS);
    expect([...PERSON_SENDS_SYSTEMS]).toEqual([
      'smartrecruiters',
      'workable',
      'paylocity',
      'workday',
      'taleo',
      'oracle_recruiting',
      'icims',
    ]);
    for (const system of PERSON_SENDS_SYSTEMS) expect(AUTO_ATS.has(system)).toBe(false);
    expect(isPersonSendsSystem('greenhouse')).toBe(false);
    expect(isPersonSendsSystem('workable')).toBe(true);
    expect(isPersonSendsSystem(null)).toBe(false);
  });

  it('T-754 AC 3: no sensitive answer is on the list of what may be filled', () => {
    expect(PERSON_SENDS_S3_KEYS).toEqual([]);
    expect(Object.isFrozen(PERSON_SENDS_S3_KEYS)).toBe(true);
  });

  it('the baseline inputs really would send automatically', () => {
    expect(classifyLane(V1_AUTO).lane).toBe('auto');
    expect(placeApplication(SENDABLE).outcome).toBe('send');
  });

  // No form adapter exists for these systems (packages/ats-adapters proves it), so `adapterReady`
  // is false for them and both policies leave the application with the person.
  it.each([...PERSON_SENDS_SYSTEMS])('lane policy v1 keeps %s with the person', (kind) => {
    const decision = classifyLane({ ...V1_AUTO, ats: { kind, adapterReady: false } });
    expect(decision.lane).toBe('manual');
    expect(decision.reasons.length).toBeGreaterThan(0);
  });

  it.each([...PERSON_SENDS_SYSTEMS])('lane policy v2 keeps %s with the person', (kind) => {
    const placed = placeApplication(with_({ ats: { kind, adapterReady: false } }));
    expect(placed.outcome).toBe('manual');
  });

  // T-754 D2: the rule is first in both policies, so a ready adapter changes nothing.
  it.each([...PERSON_SENDS_SYSTEMS].flatMap((k) => [true, false].map((r) => [k, r] as const)))(
    'T-754 AC 1: %s is Manual with reason person_sends (adapter ready: %s)',
    (kind, adapterReady) => {
      const ats = { kind, adapterReady };
      const v1 = classifyLane({ ...V1_AUTO, ats });
      expect(v1.lane).toBe('manual');
      expect(v1.reasons[0]).toEqual({
        code: 'person_sends',
        lane: 'manual',
        message: 'Manual: on this site you send the application yourself.',
      });
      const v2 = placeApplication(with_({ ats }));
      expect(v2.outcome).toBe('manual');
      expect(v2.lane).toBe('manual');
      expect(v2.reasons[0]?.code).toBe('person_sends');
    },
  );

  it('the three systems we may send on never get the reason', () => {
    for (const kind of ['greenhouse', 'lever', 'ashby']) {
      const ats = { kind, adapterReady: true };
      expect(classifyLane({ ...V1_AUTO, ats }).reasons.map((r) => r.code)).not.toContain(
        'person_sends',
      );
      expect(placeApplication(with_({ ats })).reasons.map((r) => r.code)).not.toContain(
        'person_sends',
      );
    }
  });
  it('T-754 AC 5: a vendor host is told by a whole-label match; a look-alike is nobody', () => {
    expect(personSendsSystemOfHost('apply.workable.com')).toBe('workable');
    expect(personSendsSystemOfHost('WORKABLE.com.')).toBe('workable');
    expect(personSendsSystemOfHost('acme.wd5.myworkdayjobs.com')).toBe('workday');
    expect(personSendsSystemOfHost('abcd.fa.us2.oraclecloud.com')).toBe('oracle_recruiting');
    expect(personSendsSystemOfHost('careers-acme.icims.com')).toBe('icims');
    for (const host of [
      'notworkable.com',
      'workable.com.evil.example',
      'workable-com.example',
      'boards.greenhouse.io',
      'careers.acme.example',
      '',
    ]) {
      expect(personSendsSystemOfHost(host)).toBeNull();
    }
    expect(Object.keys(PERSON_SENDS_FORM_DOMAINS).sort()).toEqual([...PERSON_SENDS_SYSTEMS].sort());
  });
});
