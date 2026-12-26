import { describe, expect, it } from 'vitest';
import { certifiesApplication, sendGroupOf } from '../answer-groups.js';
import { TAXONOMY } from '../taxonomy/index.js';

describe('send approval answer groups (T-955 condition 3)', () => {
  it('maps every taxonomy intent to exactly one group, so a new intent fails here until it is placed', () => {
    const unmapped = TAXONOMY.filter((d) => sendGroupOf(d.key) === null).map((d) => d.key);
    expect(unmapped).toEqual([]);
  });

  it('gives an unknown intent no group, which the check reads as not covered', () => {
    expect(sendGroupOf('not_an_intent')).toBeNull();
  });

  it('puts the two certifications in never, and the other consents in consents', () => {
    expect(sendGroupOf('ai_use_attestation')).toBe('never');
    expect(sendGroupOf('accuracy_attestation')).toBe('never');
    expect(sendGroupOf('privacy_consent')).toBe('consents');
    expect(sendGroupOf('sms_consent')).toBe('consents');
    expect(sendGroupOf('future_opportunities_consent')).toBe('consents');
  });

  it('flags exactly the two certifications, and they are exactly the intents in never', () => {
    const flagged = TAXONOMY.filter((d) => d.certifies === 'application').map((d) => d.key);
    const never = TAXONOMY.filter((d) => sendGroupOf(d.key) === 'never').map((d) => d.key);
    expect(flagged.sort()).toEqual(['accuracy_attestation', 'ai_use_attestation']);
    expect(never.sort()).toEqual(flagged);
    expect(certifiesApplication('accuracy_attestation')).toBe(true);
    expect(certifiesApplication('privacy_consent')).toBe(false);
    expect(certifiesApplication('not_an_intent')).toBe(false);
  });

  it('keeps every S3 intent out of contact, history and consents', () => {
    for (const d of TAXONOMY.filter((x) => x.sensitivity === 'S3')) {
      expect(['eligibility', 'self_id']).toContain(sendGroupOf(d.key));
    }
  });
});
