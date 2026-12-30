/**
 * The canonical intent taxonomy (T-205, doc 04 section 7). Version 1 is code; the seed writes it to
 * question_intents and intent_lexicon, and later versions add reviewed exemplars (review.ts).
 */
import type { IntentDef } from '../types.js';
import { ATTESTATIONS } from './attestations.js';
import { EEO } from './eeo.js';
import { ELIGIBILITY } from './eligibility.js';
import { EXPERIENCE, FREE_TEXT } from './experience.js';
import { IDENTITY } from './identity.js';
import { COMPENSATION, LOGISTICS, PER_COMPANY } from './logistics.js';

export const TAXONOMY_VERSION = 1;

export const TAXONOMY: readonly IntentDef[] = Object.freeze([
  ...IDENTITY,
  ...ELIGIBILITY,
  ...EEO,
  ...COMPENSATION,
  ...LOGISTICS,
  ...PER_COMPANY,
  ...EXPERIENCE,
  ...FREE_TEXT,
  ...ATTESTATIONS,
]);

const BY_KEY = new Map(TAXONOMY.map((d) => [d.key, d]));

export function intentByKey(key: string): IntentDef | undefined {
  return BY_KEY.get(key);
}

export function isRisky(key: string): boolean {
  // Unknown keys are treated as risky: fail closed.
  return BY_KEY.get(key)?.risk !== 'standard';
}

/** The taxonomy file each intent came from, for the send approval's answer groups (T-955, answer-groups.ts). */
export const TAXONOMY_PARTS = {
  identity: IDENTITY,
  eligibility: ELIGIBILITY,
  eeo: EEO,
  compensation: COMPENSATION,
  logistics: LOGISTICS,
  perCompany: PER_COMPANY,
  experience: EXPERIENCE,
  freeText: FREE_TEXT,
  attestations: ATTESTATIONS,
} as const;
