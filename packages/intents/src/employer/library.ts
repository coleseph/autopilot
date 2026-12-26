/**
 * The employer question library (T-968 D2, D3). An employer building an in-app form picks from these
 * entries. Each one carries its intent exactly, so a candidate's saved answer fills it with no guess
 * (AC 1). The wording, answer type and options are fixed here; the employer chooses only which
 * entries to include, their order, and whether each is required.
 *
 * Left out on purpose, and checked by the closed-by-default test:
 * - every intent the blocked-question register blocks or flags (question-rules.ts);
 * - every EEO and self-ID intent, which exists only inside the fixed self-ID block (self-id.ts);
 * - every `per_company` intent, which always goes to the candidate and so could never be filled
 *   from a saved answer;
 * - intents that need a parameter the library cannot fix (a named skill, the job's own locations).
 */
import type { AnswerType } from '../types.js';

/** Where an entry sits on the form. Mirrors the ats-core field sections the compiler maps to. */
export type LibrarySection = 'standard' | 'custom' | 'consent';

export interface LibraryEntry {
  readonly intent: string;
  readonly wording: string;
  readonly answerType: AnswerType;
  readonly options?: readonly string[];
  readonly section: LibrarySection;
}

/** Bumped whenever an entry's wording, type or options change. Stored on each form version. */
export const EMPLOYER_LIBRARY_VERSION = 1;

const YES_NO = ['Yes', 'No'] as const;

export const EMPLOYER_LIBRARY: readonly LibraryEntry[] = Object.freeze([
  // Who the candidate is, and how to reach them.
  { intent: 'first_name', wording: 'First name', answerType: 'text', section: 'standard' },
  { intent: 'last_name', wording: 'Last name', answerType: 'text', section: 'standard' },
  { intent: 'legal_name', wording: 'Full legal name', answerType: 'text', section: 'standard' },
  { intent: 'preferred_name', wording: 'Preferred name', answerType: 'text', section: 'standard' },
  {
    intent: 'pronouns',
    wording: 'Pronouns',
    answerType: 'single_select',
    options: ['she/her', 'he/him', 'they/them', 'Prefer to self-describe', 'Prefer not to say'],
    section: 'standard',
  },
  { intent: 'email', wording: 'Email', answerType: 'email', section: 'standard' },
  { intent: 'phone', wording: 'Phone', answerType: 'phone', section: 'standard' },
  { intent: 'address', wording: 'Mailing address', answerType: 'text', section: 'standard' },
  {
    intent: 'current_location',
    wording: 'Where are you based (city and state or country)?',
    answerType: 'text',
    section: 'standard',
  },
  {
    intent: 'linkedin_url',
    wording: 'LinkedIn profile URL',
    answerType: 'url',
    section: 'standard',
  },
  { intent: 'github_url', wording: 'GitHub profile URL', answerType: 'url', section: 'standard' },
  {
    intent: 'portfolio_url',
    wording: 'Portfolio or personal website URL',
    answerType: 'url',
    section: 'standard',
  },
  { intent: 'resume', wording: 'Resume', answerType: 'file', section: 'standard' },
  {
    intent: 'cover_letter_template',
    wording: 'Cover letter',
    answerType: 'long_text',
    section: 'custom',
  },
  // Eligibility that may be asked at application.
  {
    intent: 'work_authorization',
    wording: 'Are you legally authorized to work in the country where this job is located?',
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  {
    intent: 'sponsorship_required',
    wording: 'Will you now or in the future require sponsorship for employment visa status?',
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  {
    intent: 'age_18_or_over',
    wording: 'Are you at least 18 years of age?',
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  {
    intent: 'security_clearance',
    wording: 'What is your current security clearance level?',
    answerType: 'single_select',
    options: ['None', 'Public Trust', 'Secret', 'Top Secret', 'Top Secret/SCI'],
    section: 'custom',
  },
  {
    intent: 'export_control',
    wording: 'Are you a U.S. person as defined by export control regulations (ITAR/EAR)?',
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  {
    intent: 'drivers_license',
    wording: "Do you have a valid driver's license?",
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  // Experience and education.
  {
    intent: 'years_experience',
    wording: 'How many years of professional experience do you have?',
    answerType: 'number',
    section: 'custom',
  },
  {
    intent: 'education_degree',
    wording: 'What is the highest degree you have completed?',
    answerType: 'single_select',
    options: [
      'High school or equivalent',
      'Associate degree',
      "Bachelor's degree",
      "Master's degree",
      'Doctorate',
      'None of these',
    ],
    section: 'custom',
  },
  {
    intent: 'education_school',
    wording: 'School or university',
    answerType: 'text',
    section: 'custom',
  },
  { intent: 'education_field', wording: 'Field of study', answerType: 'text', section: 'custom' },
  {
    intent: 'current_employer',
    wording: 'Current or most recent employer',
    answerType: 'text',
    section: 'custom',
  },
  {
    intent: 'current_title',
    wording: 'Current or most recent job title',
    answerType: 'text',
    section: 'custom',
  },
  {
    intent: 'currently_employed',
    wording: 'Are you currently employed?',
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  {
    intent: 'certifications',
    wording: 'List any professional certifications you hold.',
    answerType: 'long_text',
    section: 'custom',
  },
  {
    intent: 'why_this_role',
    wording: 'Why are you interested in this role?',
    answerType: 'long_text',
    section: 'custom',
  },
  {
    intent: 'describe_project',
    wording: 'Describe a project you are proud of.',
    answerType: 'long_text',
    section: 'custom',
  },
  {
    intent: 'additional_information',
    wording: 'Is there anything else you would like us to know?',
    answerType: 'long_text',
    section: 'custom',
  },
  // Logistics.
  {
    intent: 'salary_expectation',
    wording: 'What are your salary expectations for this role?',
    answerType: 'money',
    section: 'custom',
  },
  {
    intent: 'relocation_willingness',
    wording: 'Are you willing to relocate for this role?',
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  {
    intent: 'remote_preference',
    wording: 'Which work arrangement do you prefer?',
    answerType: 'single_select',
    options: ['Remote', 'Hybrid', 'On-site'],
    section: 'custom',
  },
  { intent: 'start_date', wording: 'When could you start?', answerType: 'date', section: 'custom' },
  {
    intent: 'notice_period',
    wording: 'What is your notice period?',
    answerType: 'text',
    section: 'custom',
  },
  {
    intent: 'travel_willingness',
    wording: 'Are you willing to travel for this role?',
    answerType: 'yes_no',
    options: YES_NO,
    section: 'custom',
  },
  {
    intent: 'how_did_you_hear',
    wording: 'How did you hear about this job?',
    answerType: 'single_select',
    options: ['Job board', 'Company website', 'Referral', 'Social media', 'Event', 'Other'],
    section: 'custom',
  },
  // Consents and attestations. The two attestations certify something about this application, so a
  // form that requires either is never sent without the candidate's own click (T-955 D11).
  {
    intent: 'privacy_consent',
    wording: 'I have read and agree to the privacy notice.',
    answerType: 'yes_no',
    section: 'consent',
  },
  {
    intent: 'sms_consent',
    wording: 'I agree to receive text messages about my application.',
    answerType: 'yes_no',
    section: 'consent',
  },
  {
    intent: 'future_opportunities_consent',
    wording: 'You may contact me about future opportunities.',
    answerType: 'yes_no',
    section: 'consent',
  },
  {
    intent: 'accuracy_attestation',
    wording: 'I certify that the information in this application is true and complete.',
    answerType: 'yes_no',
    section: 'consent',
  },
  {
    intent: 'ai_use_attestation',
    wording: 'I confirm how AI tools were used in preparing this application.',
    answerType: 'yes_no',
    section: 'consent',
  },
]);

const BY_INTENT = new Map(EMPLOYER_LIBRARY.map((e) => [e.intent, e]));

/** The library entry for an intent, or undefined when the intent is not in the library. */
export function libraryEntry(intent: string): LibraryEntry | undefined {
  return BY_INTENT.get(intent);
}
