import type { IntentInfo } from './resolve.js';

/**
 * Seed taxonomy for T-202 tests, replaced by DB values once T-205 populates
 * question_intents.inheritance_rule (docs/design/T-202.md section 2).
 * Every S3 intent must be account_only.
 */
export const INHERITANCE_SEED: readonly IntentInfo[] = [
  { key: 'legal_name', rule: 'account_only', risk: 'standard', sensitivity: 'S2' },
  { key: 'email', rule: 'account_only', risk: 'standard', sensitivity: 'S2' },
  { key: 'phone', rule: 'account_only', risk: 'standard', sensitivity: 'S2' },
  { key: 'address', rule: 'account_only', risk: 'standard', sensitivity: 'S2' },
  { key: 'linkedin_url', rule: 'account_only', risk: 'standard', sensitivity: 'S1' },
  { key: 'work_authorization', rule: 'account_only', risk: 'risky', sensitivity: 'S2' },
  { key: 'sponsorship_required', rule: 'account_only', risk: 'risky', sensitivity: 'S2' },
  { key: 'eeo_gender', rule: 'account_only', risk: 'risky', sensitivity: 'S3' },
  { key: 'eeo_race', rule: 'account_only', risk: 'risky', sensitivity: 'S3' },
  { key: 'veteran_status', rule: 'account_only', risk: 'risky', sensitivity: 'S3' },
  { key: 'disability_status', rule: 'account_only', risk: 'risky', sensitivity: 'S3' },
  { key: 'criminal_history', rule: 'account_only', risk: 'risky', sensitivity: 'S3' },
  { key: 'date_of_birth', rule: 'account_only', risk: 'risky', sensitivity: 'S3' },
  { key: 'salary_expectation', rule: 'profile_overridable', risk: 'risky', sensitivity: 'S2' },
  { key: 'relocation_willingness', rule: 'profile_overridable', risk: 'risky', sensitivity: 'S2' },
  { key: 'why_this_role', rule: 'profile_overridable', risk: 'standard', sensitivity: 'S1' },
  {
    key: 'cover_letter_template',
    rule: 'profile_overridable',
    risk: 'standard',
    sensitivity: 'S1',
  },
  { key: 'notice_period', rule: 'profile_overridable', risk: 'standard', sensitivity: 'S1' },
  { key: 'preferred_location', rule: 'profile_overridable', risk: 'standard', sensitivity: 'S1' },
  { key: 'years_experience', rule: 'user_only', risk: 'standard', sensitivity: 'S1' },
  { key: 'education', rule: 'user_only', risk: 'standard', sensitivity: 'S1' },
  { key: 'how_did_you_hear', rule: 'user_only', risk: 'standard', sensitivity: 'S1' },
  { key: 'ai_use_attestation', rule: 'user_only', risk: 'risky', sensitivity: 'S1' },
];

const BY_KEY = new Map(INHERITANCE_SEED.map((i) => [i.key, i]));

export function seedIntent(key: string): IntentInfo | undefined {
  return BY_KEY.get(key);
}
