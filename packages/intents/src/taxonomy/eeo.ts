/**
 * Voluntary self-identification (EEO, OFCCP). S3, account-only, risky: chosen at onboarding with no
 * default (ADR-0013), never sent to a model, never composed.
 */
import { group } from './define.js';

export const EEO = group(
  { risk: 'risky', sensitivity: 'S3', rule: 'account_only', reuse: 'global' },
  [
    {
      key: 'eeo_gender',
      label: 'Gender',
      answerType: 'single_select',
      exemplars: ['Gender', 'What is your gender?', 'Gender identity'],
      lexicon: {
        phrases: [
          '^(your )?gender( identity)?$',
          '\\b(what is|please (select|identify)) your gender\\b',
          '\\bgender identity\\b',
          '\\bidentify your gender\\b',
        ],
        unless: ['transgender', 'pronoun'],
      },
    },
    {
      key: 'eeo_transgender',
      label: 'Transgender identity',
      answerType: 'single_select',
      exemplars: ['Do you identify as transgender?'],
      lexicon: {
        phrases: ['\\btransgender\\b', '\\btrans experience\\b'],
        overrides: ['eeo_gender', 'eeo_sexual_orientation'],
      },
    },
    {
      key: 'eeo_sexual_orientation',
      label: 'Sexual orientation',
      answerType: 'single_select',
      exemplars: [
        'What is your sexual orientation?',
        'How would you describe your sexual orientation?',
      ],
      lexicon: { phrases: ['\\bsexual orientation\\b', '\\blgbtq'], overrides: ['eeo_gender'] },
    },
    {
      key: 'eeo_race',
      label: 'Race',
      answerType: 'multi_select',
      exemplars: ['Race', 'Please identify your race', 'Race/Ethnicity'],
      lexicon: {
        phrases: [
          '^(your )?race( ethnicity)?$',
          '\\b(identify|select|describe) your (race|ethnicity|racial)',
          '\\brace ?(and|or)? ?ethnicity\\b',
          '\\bethnic(ity| background)\\b',
          '\\bracial\\b',
          '\\brace\\b(?! conditions?)',
        ],
      },
    },
    {
      key: 'eeo_hispanic_latino',
      label: 'Hispanic or Latino',
      answerType: 'yes_no',
      exemplars: ['Are you Hispanic/Latino?', 'Do you identify as Hispanic or Latino?'],
      lexicon: { phrases: ['\\bhispanic\\b', '\\blatin[oxa]\\b'], overrides: ['eeo_race'] },
    },
    {
      key: 'veteran_status',
      label: 'Veteran status',
      answerType: 'single_select',
      exemplars: ['Veteran status', 'Are you a protected veteran?'],
      lexicon: {
        phrases: [
          '\\bveteran\\b',
          '\\bmilitary (service|status)\\b',
          '\\barmed forces\\b',
          '\\bserved in the (u s )?(military|armed forces|army|navy|air force|marines)\\b',
        ],
      },
    },
    {
      key: 'disability_status',
      label: 'Disability status',
      answerType: 'single_select',
      exemplars: ['Disability status', 'Do you have a disability?'],
      lexicon: { phrases: ['\\bdisabilit(y|ies)\\b', '\\bdisabled\\b'], unless: ['accommodat'] },
    },
    {
      key: 'interview_accommodation',
      label: 'Interview accommodation request',
      answerType: 'long_text',
      exemplars: ['Do you require any accommodations for the interview process?'],
      lexicon: { phrases: ['\\baccommodations?\\b'], overrides: ['disability_status'] },
    },
  ],
);
