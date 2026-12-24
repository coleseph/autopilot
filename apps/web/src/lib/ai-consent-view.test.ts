import { describe, expect, it } from 'vitest';
import { parseConsentForm, safeReturn } from './ai-consent-view.js';

describe('AI consent form rules (T-924)', () => {
  it('sends the person back only to known screens', () => {
    expect(safeReturn('/onboarding')).toBe('/onboarding');
    expect(safeReturn('/settings/privacy')).toBe('/settings/privacy');
    expect(safeReturn('https://evil.test')).toBe('/');
    expect(safeReturn('//evil.test')).toBe('/');
    expect(safeReturn(null)).toBe('/');
  });

  it('accepts only a known answer with a positive whole version', () => {
    expect(parseConsentForm('granted', '3')).toEqual({ answer: 'granted', version: 3 });
    expect(parseConsentForm('declined', '1')).toEqual({ answer: 'declined', version: 1 });
    expect(parseConsentForm('maybe', '1')).toBeUndefined();
    expect(parseConsentForm('granted', '0')).toBeUndefined();
    expect(parseConsentForm('granted', '1.5')).toBeUndefined();
    expect(parseConsentForm('granted', null)).toBeUndefined();
  });
});
