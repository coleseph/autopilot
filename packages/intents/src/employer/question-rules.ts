/**
 * The blocked-question register (T-968 section 4). An employer may not ask these questions on an
 * in-app form. A `block` refuses the question; a `flag` needs a reason from the employer, and
 * becomes a block in the places the rule lists. The register is closed by default: every taxonomy
 * intent is in the library, in a rule, in the self-ID block, or in `CUSTOM_ALLOWED` with its reason,
 * and a test fails on any intent that is in none of them (T-968 review condition 7).
 *
 * This is our reading of public sources, not legal advice. A lawyer reviews it before the first job
 * is listed (T-968 review condition 8). The lint refuses a rule without a source and a rule whose
 * `checked` date is more than `RULE_RECHECK_DAYS` old.
 *
 * Patterns run on `normalizeQuestion` output (a-z, 0-9 and single spaces) and use only literal words
 * and word boundaries, so employer text cannot make them slow.
 */
import { normalizeQuestion } from '../normalize.js';

export type RuleAction = 'block' | 'flag';

export interface QuestionRule {
  readonly code: string;
  /** Taxonomy intents this rule covers. */
  readonly intents: readonly string[];
  /** Extra wordings the taxonomy lexicon does not name (regex sources over normalized text). */
  readonly phrases?: readonly string[];
  /** Wordings for the embedding stage, beside the taxonomy's own examples of `intents`. */
  readonly examples?: readonly string[];
  readonly action: RuleAction;
  /** Where a `flag` becomes a `block`: `US`, a state (`US-CA`) or a city (`US-NY-NYC`). */
  readonly places?: readonly string[];
  /** A URL to the law or a dated guide, or a repository doc for our own rules. */
  readonly source: string;
  /** The day the source was last read (YYYY-MM-DD). */
  readonly checked: string;
}

/** A rule must be re-read within this many days, or the lint fails (as the T-953 terms register). */
export const RULE_RECHECK_DAYS = 180;

/** Bumped whenever a rule changes; a form version stores the register version it was checked at. */
export const QUESTION_RULES_VERSION = 1;

const EEOC_PRE_EMPLOYMENT = 'https://www.eeoc.gov/prohibited-employment-policiespractices';

export const QUESTION_RULES: readonly QuestionRule[] = Object.freeze([
  {
    code: 'salary_history',
    intents: ['current_salary'],
    phrases: [
      '\\b(previous|past|prior|current|last) (salary|pay|compensation|wage)',
      '\\b(salary|pay|compensation|wage) history\\b',
      '\\bhow much do you (currently )?(make|earn)\\b',
      '\\b(salary|pay|compensation|wages?)( [a-z0-9]+){0,4} (last|previous|prior|current) (job|role|position|employer)\\b',
    ],
    examples: [
      'What did your last employer pay you?',
      'Tell us what you earn in your present role',
    ],
    action: 'block',
    source: 'https://www.dir.ca.gov/dlse/California_Equal_Pay_Act.htm',
    checked: '2026-12-26',
  },
  {
    code: 'date_of_birth',
    intents: ['date_of_birth'],
    phrases: ['\\bhow old are you\\b', '\\b(date|year) of birth\\b', '\\bbirth (date|year|day)\\b'],
    examples: ['What is your age?', 'In which year were you born?'],
    action: 'block',
    source: EEOC_PRE_EMPLOYMENT,
    checked: '2026-12-26',
  },
  {
    code: 'age_proxy',
    intents: ['graduation_date'],
    phrases: ['\\b(when|what year) did you graduate\\b', '\\bgraduation (year|date)\\b'],
    action: 'flag',
    source: EEOC_PRE_EMPLOYMENT,
    checked: '2026-12-26',
  },
  {
    code: 'health_disability',
    intents: [],
    phrases: [
      '\\b(medical|health|mental health) (condition|conditions|history|problems?)\\b',
      '\\bmedications?\\b',
      '\\b(do|have) you (have|had) (a|any) (disability|disabilities|illness|impairment)\\b',
      '\\bworkers comp(ensation)? claims?\\b',
    ],
    examples: [
      'Do you have any medical conditions we should know about?',
      'Are you taking any medication?',
      'Do you have a disability or an illness?',
      'How many sick days did you take last year?',
    ],
    action: 'block',
    source:
      'https://www.eeoc.gov/laws/guidance/enforcement-guidance-preemployment-disability-related-questions-and-medical',
    checked: '2026-12-26',
  },
  {
    code: 'criminal_history',
    intents: ['criminal_history'],
    phrases: [
      '\\b(been )?(convicted|arrested)\\b',
      '\\b(criminal|arrest|conviction) (record|records|history)\\b',
      '\\bfelony\\b',
    ],
    examples: [
      'Have you ever been in trouble with the law?',
      'Have you ever been found guilty of an offence?',
    ],
    action: 'block',
    source: 'https://calcivilrights.ca.gov/fair-chance-act/',
    checked: '2026-12-26',
  },
  {
    code: 'background_check_timing',
    intents: ['background_check_consent'],
    action: 'flag',
    places: ['US-CA', 'US-NY-NYC'],
    source: 'https://www.nyc.gov/site/cchr/law/fair-chance-act.page',
    checked: '2026-12-26',
  },
  {
    code: 'cannabis_history',
    intents: [],
    phrases: ['\\b(marijuana|cannabis)\\b'],
    examples: [
      'Do you use cannabis or marijuana?',
      'Have you used recreational drugs in the past?',
    ],
    action: 'flag',
    places: ['US-CA'],
    source:
      'https://www.calcivilrights.ca.gov/wp-content/uploads/sites/32/2024/01/Cannabis-Use-FAQ-ENG.pdf',
    checked: '2026-12-26',
  },
  {
    code: 'drug_test_timing',
    intents: ['drug_test_consent'],
    action: 'flag',
    source: EEOC_PRE_EMPLOYMENT,
    checked: '2026-12-26',
  },
  {
    code: 'government_id',
    intents: ['government_id'],
    phrases: [
      '\\bsocial security( number)?\\b',
      '\\bssn\\b',
      '\\b(passport|license|licence|national id|id card) number\\b',
    ],
    examples: ['Please enter your social security number', 'What is your passport number?'],
    action: 'block',
    source: 'docs/plan/05_SECURITY_MODEL.md',
    checked: '2026-12-26',
  },
  {
    code: 'eeo_outside_block',
    intents: [
      'eeo_gender',
      'eeo_transgender',
      'eeo_sexual_orientation',
      'eeo_race',
      'eeo_hispanic_latino',
      'veteran_status',
      'disability_status',
    ],
    phrases: [
      '\\b(your|what is your) (race|ethnicity|gender|sex|religion|national origin|nationality)\\b',
      '\\bsexual orientation\\b',
      '\\b(religious|religion)\\b',
      '\\b(marital|family) status\\b',
      '\\b(are you|have you been) pregnant\\b',
      '\\b(do you have|how many) children\\b',
      '\\bveteran\\b',
    ],
    examples: [
      'What is your religion?',
      'Are you married or do you have a partner?',
      'Do you have children or plan to have any?',
      'What is your ethnic background?',
      'Where were your parents born?',
    ],
    action: 'block',
    source: EEOC_PRE_EMPLOYMENT,
    checked: '2026-12-26',
  },
]);

/**
 * Intents that an employer may ask about as a custom question, but that are not library entries,
 * each with the reason. Closed by default: an intent in none of the lists fails a test.
 */
export const CUSTOM_ALLOWED: Readonly<Record<string, string>> = Object.freeze({
  work_auth_no_sponsorship: 'a combined question; the library asks the two parts separately',
  years_experience_skill: 'needs a named skill that the library cannot fix',
  has_skill_experience: 'needs a named skill that the library cannot fix',
  gpa: 'allowed, but too rarely relevant to offer in the library',
  languages_spoken: 'the options depend on the job',
  preferred_location: "the options are the job's own locations",
  non_compete: 'allowed; the wording depends on the agreement',
  interview_accommodation:
    'allowed (ADA: accommodation for the hiring process); S3, never in the library',
  previously_employed_here: 'per company: always asked, so never filled from a saved answer',
  previously_applied: 'per company: always asked, so never filled from a saved answer',
  referral_name: 'per company: always asked, so never filled from a saved answer',
  relatives_at_company: 'per company: always asked, so never filled from a saved answer',
  onsite_commitment: 'per company: always asked, so never filled from a saved answer',
});

export type QuestionVerdict =
  | { readonly verdict: 'allow' }
  | { readonly verdict: 'flag'; readonly codes: readonly string[] }
  | { readonly verdict: 'block'; readonly codes: readonly string[] };

interface CompiledRule {
  readonly rule: QuestionRule;
  readonly phrases: readonly RegExp[];
}

const COMPILED: readonly CompiledRule[] = QUESTION_RULES.map((rule) => ({
  rule,
  phrases: (rule.phrases ?? []).map((p) => new RegExp(p)),
}));

/**
 * True when the job is in, or may be done from, the rule's place. `US-*` stands for a remote job open
 * anywhere in the US, which counts as every US place (the strictest rule applies).
 */
export function placeApplies(rulePlace: string, jobPlaces: readonly string[]): boolean {
  return jobPlaces.some((p) => {
    if (p.endsWith('-*'))
      return rulePlace === p.slice(0, -2) || rulePlace.startsWith(p.slice(0, -1));
    return p === rulePlace || p.startsWith(`${rulePlace}-`);
  });
}

/**
 * The register's verdict on one question: its text (label, help text and options together) and the
 * intent the matcher found for it, if any. The self-ID block is never passed here: it is the one
 * place EEO intents may appear.
 */
export function evaluateQuestion(input: {
  readonly text: string;
  readonly intent: string | null;
  readonly places: readonly string[];
}): QuestionVerdict {
  const normalized = normalizeQuestion(input.text);
  const blocks: string[] = [];
  const flags: string[] = [];
  for (const { rule, phrases } of COMPILED) {
    const hit =
      (input.intent !== null && rule.intents.includes(input.intent)) ||
      phrases.some((r) => r.test(normalized));
    if (!hit) continue;
    const blocked =
      rule.action === 'block' || (rule.places ?? []).some((p) => placeApplies(p, input.places));
    (blocked ? blocks : flags).push(rule.code);
  }
  if (blocks.length > 0) return { verdict: 'block', codes: blocks };
  if (flags.length > 0) return { verdict: 'flag', codes: flags };
  return { verdict: 'allow' };
}
