/**
 * Legal eligibility, checks and identifiers. All risky: only a stored, user-confirmed answer
 * may fill them (doc 04 section 7), and the model stage may never assign one.
 */
import { group } from './define.js';

export const ELIGIBILITY = group(
  { risk: 'risky', sensitivity: 'S2', rule: 'account_only', reuse: 'global' },
  [
    {
      key: 'work_authorization',
      label: 'Authorized to work',
      answerType: 'yes_no',
      exemplars: [
        'Are you legally authorized to work in the United States?',
        'Are you eligible to work in the US?',
        'Do you have the legal right to work in this country?',
      ],
      lexicon: {
        phrases: [
          '\\b(legally )?(authori[sz]ed|eligible|permitted) to work\\b',
          '\\bwork authori[sz]ation\\b',
          '\\bauthori[sz]ation to work\\b',
          '\\blegally (able|allowed) to work\\b',
          '\\b(legal )?right to work\\b',
          '\\bwork (permit|eligibility)\\b',
        ],
        unless: ['clearance'],
      },
    },
    {
      key: 'sponsorship_required',
      label: 'Requires visa sponsorship',
      answerType: 'yes_no',
      exemplars: [
        'Will you now or in the future require sponsorship for employment visa status?',
        'Do you require visa sponsorship?',
        'Will you need us to sponsor a work visa?',
      ],
      lexicon: {
        phrases: [
          '\\bsponsor(ship|ed|ing)?\\b',
          '\\b(h ?1 ?b|work visa|visa status|employment visa)\\b',
        ],
        unless: [
          '\\bauthori[sz]ed to work\\b.*\\bwithout\\b',
          '\\beligible to work\\b.*\\bwithout\\b',
        ],
      },
    },
    {
      key: 'work_auth_no_sponsorship',
      label: 'Authorized to work without sponsorship',
      answerType: 'yes_no',
      exemplars: [
        'Are you legally authorized to work in the United States without the need for employer sponsorship?',
        'Are you eligible to work in the US without requiring visa sponsorship now or in the future?',
      ],
      lexicon: {
        phrases: [
          '\\b((authori[sz]ed|eligible|permitted|able) to|can you|legally) work\\b.*\\bwithout\\b.*\\bsponsor',
        ],
        overrides: ['work_authorization', 'sponsorship_required'],
      },
    },
    {
      key: 'age_18_or_over',
      label: 'At least 18 years old',
      answerType: 'yes_no',
      exemplars: ['Are you at least 18 years of age?', 'Are you 18 years or older?'],
      lexicon: {
        phrases: [
          '\\b(at least|over|older than) (the age of )?18\\b',
          '\\b18 (years )?(of age )?or older\\b',
          '\\b18 years of age\\b',
        ],
      },
    },
    {
      key: 'date_of_birth',
      label: 'Date of birth',
      sensitivity: 'S3',
      answerType: 'date',
      exemplars: ['Date of birth', 'Birthdate'],
      lexicon: { phrases: ['\\bdate of birth\\b', '\\bbirth ?(date|day)\\b', '^dob$'] },
    },
    {
      key: 'government_id',
      label: 'Government identifier',
      sensitivity: 'S3',
      answerType: 'text',
      exemplars: ['Social Security Number', 'National ID number', 'Passport number'],
      lexicon: {
        phrases: [
          '\\bsocial security( number)?\\b',
          '^ssn\\b',
          '\\bnational (id|identification|insurance) (number|no)\\b',
          '\\bpassport number\\b',
          '\\b(drivers? )?licen[cs]e number\\b',
          '\\b(tax|taxpayer) id(entification)? number\\b',
        ],
      },
    },
    {
      key: 'criminal_history',
      label: 'Criminal history',
      sensitivity: 'S3',
      answerType: 'yes_no',
      exemplars: ['Have you ever been convicted of a felony?', 'Do you have a criminal record?'],
      lexicon: {
        phrases: [
          '\\bconvicted\\b',
          '\\bfelony\\b',
          '\\bcriminal (record|history|conviction|offen[cs]e)',
          '\\bpled (guilty|no contest)\\b',
        ],
      },
    },
    {
      key: 'security_clearance',
      label: 'Security clearance',
      answerType: 'single_select',
      exemplars: [
        'Do you hold an active security clearance?',
        'What is your current clearance level?',
      ],
      lexicon: { phrases: ['\\b(security )?clearance\\b', '\\bts ?sci\\b', '\\btop secret\\b'] },
    },
    {
      key: 'export_control',
      label: 'U.S. person (export control)',
      answerType: 'yes_no',
      exemplars: [
        'Are you a U.S. person as defined by export control regulations?',
        'Are you a US citizen or permanent resident (ITAR)?',
      ],
      lexicon: {
        phrases: ['\\bexport control', '\\bitar\\b', '\\bu ?s persons?\\b'],
        overrides: ['work_authorization'],
      },
    },
    {
      key: 'background_check_consent',
      label: 'Agrees to a background check',
      rule: 'user_only',
      answerType: 'yes_no',
      exemplars: [
        'Are you willing to undergo a background check?',
        'Do you consent to a background check?',
      ],
      lexicon: {
        phrases: ['\\bbackground (check|screening|investigation)\\b'],
        overrides: ['criminal_history'],
      },
    },
    {
      key: 'drug_test_consent',
      label: 'Agrees to a drug screen',
      rule: 'user_only',
      answerType: 'yes_no',
      exemplars: [
        'Are you willing to take a drug test?',
        'Will you submit to a pre-employment drug screen?',
      ],
      lexicon: { phrases: ['\\bdrug (test|screen)', '\\btoxicology\\b'] },
    },
    {
      key: 'non_compete',
      label: 'Bound by a non-compete',
      rule: 'user_only',
      answerType: 'yes_no',
      exemplars: [
        'Are you subject to a non-compete agreement?',
        'Do you have any restrictive covenants with a current employer?',
      ],
      lexicon: {
        phrases: ['\\bnon ?compete\\b', '\\bnon ?solicit', '\\brestrictive covenants?\\b'],
        overrides: ['current_employer'],
      },
    },
    {
      key: 'drivers_license',
      label: "Holds a valid driver's license",
      risk: 'standard',
      sensitivity: 'S1',
      rule: 'user_only',
      answerType: 'yes_no',
      exemplars: ["Do you have a valid driver's license?"],
      lexicon: {
        phrases: ['\\b(valid|current) drivers? licen[cs]e\\b', '\\bhave a drivers? licen[cs]e\\b'],
        unless: ['number'],
      },
    },
  ],
);
