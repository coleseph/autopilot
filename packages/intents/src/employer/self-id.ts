/**
 * The voluntary self-identification block (T-968 D7). It is fixed and versioned: an employer turns
 * it on or off, and can neither edit nor reorder it. Every question offers "I don't wish to answer".
 * The answers are S3. They are filled only from the candidate's own onboarding choices, with no
 * default (ADR-0013), and an employer only ever sees suppressed counts (T-968 review condition 1).
 *
 * The wording follows the EEO-1 categories and the OFCCP self-identification forms. A lawyer reviews
 * it before the first job is listed (T-968 review condition 8, launch checklist).
 */
import type { AnswerType } from '../types.js';

export const DECLINE = "I don't wish to answer";

export interface SelfIdQuestion {
  /** The EEO intent, from the taxonomy. The only place these intents may appear on a native form. */
  readonly intent: string;
  readonly wording: string;
  readonly answerType: Extract<AnswerType, 'single_select' | 'multi_select'>;
  readonly options: readonly string[];
}

export interface SelfIdBlock {
  readonly key: string;
  readonly intro: string;
  readonly questions: readonly SelfIdQuestion[];
}

const US_2026_1: SelfIdBlock = {
  key: 'us-2026-1',
  intro:
    'These questions are voluntary. Your answers do not affect your application, and the hiring team never sees them for any one person: the employer sees only totals across many applicants.',
  questions: [
    {
      intent: 'eeo_gender',
      wording: 'Gender',
      answerType: 'single_select',
      options: ['Female', 'Male', DECLINE],
    },
    {
      intent: 'eeo_hispanic_latino',
      wording: 'Are you Hispanic or Latino?',
      answerType: 'single_select',
      options: ['Yes', 'No', DECLINE],
    },
    {
      intent: 'eeo_race',
      wording: 'Race (select all that apply)',
      answerType: 'multi_select',
      options: [
        'American Indian or Alaska Native',
        'Asian',
        'Black or African American',
        'Native Hawaiian or Other Pacific Islander',
        'White',
        DECLINE,
      ],
    },
    {
      intent: 'veteran_status',
      wording: 'Veteran status',
      answerType: 'single_select',
      options: ['I am a protected veteran', 'I am not a protected veteran', DECLINE],
    },
    {
      intent: 'disability_status',
      wording: 'Disability status',
      answerType: 'single_select',
      options: [
        'Yes, I have a disability (or previously had a disability)',
        'No, I do not have a disability and have not had one in the past',
        DECLINE,
      ],
    },
  ],
};

export const SELF_ID_BLOCKS: Readonly<Record<string, SelfIdBlock>> = Object.freeze({
  [US_2026_1.key]: US_2026_1,
});

/** The block a new form version uses. An existing version keeps the key it was published with. */
export const CURRENT_SELF_ID_BLOCK = US_2026_1.key;
