/**
 * T-968 review condition 3 and cole's certification rule: on an in-app form only the library
 * attestation certifies. A custom question that certifies is blocked with `use_library_attestation`,
 * whether or not the lexicon caught it.
 */
import { describe, expect, it } from 'vitest';
import { CERTIFICATION_WORDS } from '../certification-words.js';
import { checkNativeForm, compileNativeForm, type NativeFormDraft } from '../employer/form.js';
import { normalizeQuestion } from '../normalize.js';

const custom = (label: string, type: 'short_text' | 'single' = 'short_text'): NativeFormDraft => ({
  libraryVersion: 1,
  questions: [
    {
      kind: 'custom',
      id: 'q',
      type,
      label,
      required: true,
      ...(type === 'single' ? { options: ['Yes', 'No'] } : {}),
    },
  ],
  selfId: false,
});

const CERTIFYING_LABELS = [
  'I confirm that everything above is accurate',
  'By submitting I attest that the information is true and correct',
  'I certify the above',
  'I acknowledge the hiring process',
  'Do you agree to the terms?',
  'Type your full name as your e-signature',
  'I declare under penalty of perjury',
  'I consent to the privacy policy',
  'Everything here is truthful',
];

describe('custom certifications are blocked (T-968 condition 3, cole’s rule)', () => {
  it.each(CERTIFYING_LABELS)('blocks %s and points at the library attestation', (label) => {
    for (const type of ['short_text', 'single'] as const) {
      const findings = checkNativeForm(custom(label, type), ['US-*']);
      expect(findings).toHaveLength(1);
      expect(findings[0]?.useLibrary).toBe('accuracy_attestation');
      expect(findings[0]?.result).toMatchObject({ verdict: 'block' });
      const r = findings[0]?.result;
      expect(r?.verdict === 'block' && r.codes.includes('use_library_attestation')).toBe(true);
    }
  });

  it('leaves an ordinary custom question alone', () => {
    for (const label of ['Favourite tool?', 'Preferred team', 'Team size led'])
      expect(checkNativeForm(custom(label), ['US-*'])).toEqual([]);
  });

  it('the library attestation still compiles to certifies: true, and passes the check', () => {
    const draft: NativeFormDraft = {
      libraryVersion: 1,
      questions: [{ kind: 'library', id: 'a', intent: 'accuracy_attestation', required: true }],
      selfId: false,
    };
    expect(compileNativeForm(draft).certifies).toBe(true);
    expect(checkNativeForm(draft, ['US-*'])).toEqual([]);
  });

  it('matches whole words only', () => {
    for (const t of ['designer', 'assignment', 'confirmation', 'agreement'])
      expect(CERTIFICATION_WORDS.test(normalizeQuestion(t)), t).toBe(
        t === 'confirmation' || t === 'agreement',
      );
  });
});
