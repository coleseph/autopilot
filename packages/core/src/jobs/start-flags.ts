/**
 * The two eligibility flags the start page counts on (T-865 D3), read from a posting's own words
 * with the detector rules. No model call: a guess must not rule a job out for a visitor.
 */
import { DETECTOR_RULES, type DetectorRule } from './knockouts.data.js';

interface StartEligibilityFlags {
  /** "Citizens only", "US person (ITAR/EAR)", "citizen or permanent resident": one flag, as in T-864. */
  readonly needsUsPerson: boolean;
  /** A clearance the person must already hold. "Able to obtain" does not set it. */
  readonly needsClearance: boolean;
}

/** Someone who holds none may still apply where the sentence only asks for the ability to get one. */
const CAN_GET =
  /\b(?:able|willing|eligib\w*|ability|can|capable)\s+(?:to\s+|for\s+)?(?:obtain|get|acquire|be\s+granted|hold|maintain)|\beligibility\b|\beligible\s+for\b/i;
/** Words that say the person must hold one already. */
const MUST_HOLD =
  /\b(?:active|current|valid|existing|currently\s+hold|must\s+(?:have|hold|possess)|already\s+(?:hold|have)|TS\s*\/\s*SCI|polygraph)\b/i;

const CITIZEN_RULES: readonly DetectorRule[] = DETECTOR_RULES.filter(
  (r) => r.kind === 'citizenship',
);
const CLEARANCE_RULES: readonly DetectorRule[] = DETECTOR_RULES.filter(
  (r) => r.kind === 'clearance',
);

/** The sentence around a match, cut at full stops and line breaks. */
function sentenceAround(text: string, index: number, length: number): string {
  const before =
    text
      .slice(0, index)
      .split(/[.!?\n]/u)
      .pop() ?? '';
  const after = text.slice(index + length).split(/[.!?\n]/u)[0] ?? '';
  return `${before}${text.slice(index, index + length)}${after}`;
}

/** True when any match of the rule asks for a clearance that is held now. */
function asksForHeld(text: string, rule: DetectorRule): boolean {
  const all = new RegExp(rule.pattern.source, rule.pattern.flags.replace('g', '') + 'g');
  for (const m of text.matchAll(all)) {
    const sentence = sentenceAround(text, m.index, m[0].length);
    if (MUST_HOLD.test(sentence) || !CAN_GET.test(sentence)) return true;
  }
  return false;
}

export function startEligibilityFlags(description: string): StartEligibilityFlags {
  return {
    needsUsPerson: CITIZEN_RULES.some((r) => r.pattern.test(description)),
    needsClearance: CLEARANCE_RULES.some((r) => asksForHeld(description, r)),
  };
}
