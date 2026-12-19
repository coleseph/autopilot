import { COMPOSE_POLICY, composePolicy } from '@autopilot/core';
import { describe, expect, it } from 'vitest';
import { intentByKey, TAXONOMY } from '../index.js';

describe('compose policy vs taxonomy (T-404 AC 1, layer 1)', () => {
  it('every policy key is a taxonomy intent', () => {
    for (const key of Object.keys(COMPOSE_POLICY)) expect(intentByKey(key), key).toBeDefined();
  });

  it('no risky, S2, S3 or per-company intent is composable', () => {
    for (const def of TAXONOMY) {
      const unsafe =
        def.risk === 'risky' ||
        def.sensitivity === 'S2' ||
        def.sensitivity === 'S3' ||
        def.reuse === 'per_company';
      if (unsafe) expect(composePolicy(def.key).kind, def.key).toBe('never');
    }
  });

  it('every composable intent is a profile-overridable or user rule, never account-only', () => {
    for (const def of TAXONOMY) {
      if (composePolicy(def.key).kind !== 'never')
        expect(def.rule, def.key).not.toBe('account_only');
    }
  });
});
