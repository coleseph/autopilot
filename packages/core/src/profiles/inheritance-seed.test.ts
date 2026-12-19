import { describe, expect, it } from 'vitest';
import { INHERITANCE_SEED } from './inheritance-seed.js';

describe('inheritance seed', () => {
  it('every S3-sensitivity intent is account_only', () => {
    const s3 = INHERITANCE_SEED.filter((i) => i.sensitivity === 'S3');
    expect(s3.length).toBeGreaterThan(0);
    for (const i of s3) expect(i.rule).toBe('account_only');
  });
  it('keys are unique and every class is represented', () => {
    expect(new Set(INHERITANCE_SEED.map((i) => i.key)).size).toBe(INHERITANCE_SEED.length);
    for (const rule of ['account_only', 'profile_overridable', 'user_only'])
      expect(INHERITANCE_SEED.some((i) => i.rule === rule)).toBe(true);
  });
});
