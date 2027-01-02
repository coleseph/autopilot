/** T-754 part 3: the two pure rules of the step-fill service (where an address is, what is withheld). */
import { PERSON_SENDS_S3_KEYS } from '@autopilot/contracts';
import { TAXONOMY } from '@autopilot/intents';
import { describe, expect, it } from 'vitest';
import { FAKE_STEP_SYSTEM as FAKE } from '../../test/step-fill';
import { placeOf, withheldReason } from './rules';
import type { StepTenantResolver } from './types';

const THROWS: StepTenantResolver = {
  system: 'smartrecruiters',
  tenantOf: () => {
    throw new Error('rule broke');
  },
};

describe('T-754 AC 5: where an address is', () => {
  it('a system rule places its own address and nothing else', () => {
    expect(placeOf('https://apply.workable.example/exampleco/j/ABC123/apply', [FAKE])).toEqual({
      system: 'workable',
      tenant: 'exampleco',
      jobRef: 'ABC123',
    });
    for (const bad of [
      'not an address',
      'http://apply.workable.example/exampleco/j/ABC123',
      'https://user:pw@apply.workable.example/exampleco/j/ABC123',
      'https://user@apply.workable.example/exampleco/j/ABC123',
      'https://apply.workable.example:8443/exampleco/j/ABC123',
      'https://apply.workable.example.evil.test/exampleco/j/ABC123',
      'https://jobs.exampleco.test/apply/ABC123',
      'https://apply.workable.example/exampleco/sign-in',
    ]) {
      expect(placeOf(bad, [FAKE]), bad).toBeNull();
    }
  });

  it('no rule is no place, and a rule that throws is no place', () => {
    expect(placeOf('https://apply.workable.example/exampleco/j/ABC123', [])).toBeNull();
    expect(placeOf('https://apply.workable.example/exampleco/j/ABC123', [THROWS])).toBeNull();
    expect(placeOf('https://apply.workable.example/exampleco/j/ABC123', [THROWS, FAKE])).toEqual({
      system: 'workable',
      tenant: 'exampleco',
      jobRef: 'ABC123',
    });
  });
});

describe('T-754 AC 3: what the server never answers', () => {
  it("cole 2027-01-01: race, gender, disability, veteran status, criminal record and birth date are the person's to answer", () => {
    expect(PERSON_SENDS_S3_KEYS).toEqual([]);
    const s3 = TAXONOMY.filter((d) => d.sensitivity === 'S3');
    for (const kind of [
      /race|ethnic/,
      /gender/,
      /disab/,
      /veteran/,
      /crim|convict|felon/,
      /birth|dob/,
    ]) {
      const keys = s3.filter((d) => kind.test(d.key)).map((d) => d.key);
      expect(keys.length, String(kind)).toBeGreaterThan(0);
      for (const key of keys) expect(withheldReason(key), key).not.toBeNull();
    }
  });

  it('an unknown key and every S3 key are withheld', () => {
    expect(withheldReason('no_such_key')).toBe('sensitive');
    const s3 = TAXONOMY.filter((d) => d.sensitivity === 'S3');
    expect(s3.length).toBeGreaterThan(0);
    for (const d of s3) expect(withheldReason(d.key), d.key).not.toBeNull();
  });

  it('a choice only the person makes, and anything that certifies, is never filled', () => {
    const own = TAXONOMY.filter((d) => d.rule === 'user_only' || d.certifies !== undefined);
    expect(own.length).toBeGreaterThan(0);
    for (const d of own) expect(withheldReason(d.key), d.key).toBe('never_filled');
  });

  it('ordinary contact answers are not withheld', () => {
    for (const key of ['email', 'phone', 'legal_name']) expect(withheldReason(key), key).toBeNull();
  });
});
