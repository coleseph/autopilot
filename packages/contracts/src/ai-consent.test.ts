import { describe, expect, it } from 'vitest';
import {
  AI_CONSENT_VERSION,
  AI_DISCLOSURE,
  AiDisclosure,
  aiConsentState,
  currentDisclosure,
} from './ai-consent';

const at = new Date('2026-12-24T00:00:00Z');

describe('aiConsentState (T-924 D6, test 4)', () => {
  it('asks when there is no answer', () => {
    expect(aiConsentState({ answer: null, version: null, at: null }, 2)).toEqual({
      ask: true,
      allowed: false,
    });
  });
  it('asks when the answer is for an older disclosure, grant or decline', () => {
    expect(aiConsentState({ answer: 'granted', version: 1, at }, 2)).toEqual({
      ask: true,
      allowed: false,
    });
    expect(aiConsentState({ answer: 'declined', version: 1, at }, 2)).toEqual({
      ask: true,
      allowed: false,
    });
  });
  it('does not ask again after a decline at the current version', () => {
    expect(aiConsentState({ answer: 'declined', version: 2, at }, 2)).toEqual({
      ask: false,
      allowed: false,
    });
  });
  it('allows only a grant at the current version or later', () => {
    expect(aiConsentState({ answer: 'granted', version: 2, at }, 2)).toEqual({
      ask: false,
      allowed: true,
    });
    expect(aiConsentState({ answer: 'granted', version: 3, at }, 2)).toEqual({
      ask: false,
      allowed: true,
    });
  });
  it('defaults to the generated version', () => {
    expect(aiConsentState({ answer: 'granted', version: AI_CONSENT_VERSION, at }).allowed).toBe(
      true,
    );
  });
});

describe('the generated disclosure', () => {
  it('parses against the contract and names every AI provider', () => {
    const d = currentDisclosure();
    expect(AiDisclosure.safeParse(d).success).toBe(true);
    expect(d.providers.map((p) => p.name)).toEqual(['Amazon Transcribe', 'Anthropic', 'Voyage AI']);
    expect(d.neverSent.join(' ')).toMatch(/self-identification/i);
    expect(d.pendingCounsel).toBe(true);
    expect(AI_DISCLOSURE.providers).toHaveLength(3);
  });
});
