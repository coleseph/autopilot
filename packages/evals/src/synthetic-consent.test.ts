import { describe, expect, it } from 'vitest';
import { syntheticDataConsent } from './synthetic-consent.js';

describe('replay harness consent (T-924)', () => {
  it('allows the synthetic eval data, for any user id', async () => {
    expect(await syntheticDataConsent.isGranted('0190f000-0000-7000-8000-00000000000a')).toBe(true);
  });
});
