/**
 * Words of a certification or consent (cole's rule, ADR-0033: certifying always takes the person's own
 * click). One list for every backstop that must catch a certification no intent phrase matched:
 *
 * - the employer form check (T-968): a custom question with one of these words is blocked, so the
 *   library attestation is the only way an in-app form certifies;
 * - saved question answers (T-956 ask once, #806): such an answer is never saved or reused.
 *
 * Matched on whole words of the normalised text (`normalizeQuestion`). A false hit only refuses: the
 * employer uses the library question, or the person is asked again.
 */
const CERTIFICATION_WORD_SOURCES: readonly string[] = Object.freeze([
  'certif\\w*',
  'attest\\w*',
  'acknowledg\\w*',
  'agree\\w*',
  'consent\\w*',
  'affirm\\w*',
  'declar\\w*',
  'confirm\\w*',
  'accurate\\w*',
  'truthful\\w*',
  'true and correct',
  'signature',
  'sign',
  'signed',
  'e ?sign\\w*',
  'terms',
  'privacy policy',
  'penalty of perjury',
]);

export const CERTIFICATION_WORDS = new RegExp(`\\b(${CERTIFICATION_WORD_SOURCES.join('|')})\\b`);
