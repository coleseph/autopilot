/** Compensation, location, timing and how the candidate found the role. */
import { group } from './define.js';

export const COMPENSATION = group(
  { risk: 'risky', sensitivity: 'S2', rule: 'profile_overridable', reuse: 'global' },
  [
    {
      key: 'salary_expectation',
      label: 'Salary expectation',
      answerType: 'money',
      exemplars: [
        'What are your salary expectations?',
        'Desired compensation',
        'What is your expected base salary?',
      ],
      lexicon: {
        phrases: [
          '\\b(salary|compensation|pay|wage)s? (expectations?|requirements?|range|desired)\\b',
          '\\b(desired|expected|target|required) (base )?(salary|compensation|pay|wage)',
          '\\bexpect(ed|ing)? (to be paid|to earn|in (terms of )?(salary|compensation))\\b',
          '\\bsalary\\b',
        ],
        unless: [
          '\\bcurrent\\b',
          '\\bstructure\\b',
          '\\bposted\\b',
          '\\bmost recent\\b',
          '\\bprevious\\b',
          '\\bcomfortable with\\b',
        ],
      },
    },
    {
      key: 'current_salary',
      label: 'Current salary',
      rule: 'user_only',
      answerType: 'money',
      exemplars: ['What is your current salary?', 'Current compensation'],
      lexicon: {
        phrases: ['\\b(current|most recent|previous) (base )?(salary|compensation|pay)\\b'],
        overrides: ['salary_expectation'],
      },
    },
    {
      key: 'relocation_willingness',
      label: 'Willing to relocate',
      answerType: 'yes_no',
      exemplars: ['Are you willing to relocate?', 'Would you be open to relocating for this role?'],
      lexicon: {
        phrases: ['\\breloca(te|ting|tion)\\b'],
        overrides: ['current_location', 'preferred_location'],
      },
    },
  ],
);

export const LOGISTICS = group(
  { risk: 'standard', sensitivity: 'S1', rule: 'profile_overridable', reuse: 'global' },
  [
    {
      key: 'preferred_location',
      label: 'Preferred office location',
      answerType: 'single_select',
      exemplars: [
        'Which office location do you prefer?',
        'Preferred location',
        'Which of our offices would you like to work from?',
      ],
      lexicon: {
        phrases: [
          '\\bpreferred (office |work )?location\\b',
          '\\bwhich (of our )?(office|location|hub)s?\\b',
          '\\boffice (location )?preference\\b',
          '\\blocation preference\\b',
        ],
      },
    },
    {
      key: 'remote_preference',
      label: 'Remote, hybrid or onsite preference',
      answerType: 'single_select',
      exemplars: [
        'Are you looking for remote, hybrid or onsite work?',
        'Work arrangement preference',
      ],
      lexicon: {
        phrases: [
          '\\b(remote|hybrid|in office|onsite|on site) (or|vs|versus) (remote|hybrid|in office|onsite|on site)\\b',
          '\\bwork (arrangement|setup|location type) preference\\b',
          '\\bprefer (to work )?(remote|hybrid)',
        ],
      },
    },
    {
      key: 'start_date',
      label: 'Earliest start date',
      answerType: 'date',
      exemplars: [
        'When can you start?',
        'Earliest start date',
        'When would you be available to start?',
      ],
      lexicon: {
        phrases: [
          '\\b(earliest|desired|preferred|available|availability|potential) start( date)?\\b',
          '\\bwhen (can|could|would) you (be (able|available) to )?start\\b',
          '\\bavailable to (start|begin)\\b',
          '\\bstart date\\b',
        ],
      },
    },
    {
      key: 'notice_period',
      label: 'Notice period',
      answerType: 'text',
      exemplars: [
        'What is your notice period?',
        'How much notice do you need to give your current employer?',
      ],
      lexicon: {
        phrases: [
          '\\bnotice period\\b',
          '\\bhow much notice\\b',
          '\\bnotice (do you need|required)\\b',
        ],
        overrides: ['start_date', 'current_employer'],
      },
    },
    {
      key: 'travel_willingness',
      label: 'Willing to travel',
      answerType: 'yes_no',
      exemplars: [
        'Are you willing to travel up to 25% of the time?',
        'Are you comfortable with business travel?',
      ],
      lexicon: {
        phrases: [
          '\\b(willing|able|open|comfortable) (to|with) (business )?travel',
          '\\btravel (up to|requirement|approximately|\\d+)',
          '\\b\\d+ (percent )?(of the time )?travel\\b',
        ],
      },
    },
    {
      key: 'how_did_you_hear',
      label: 'How did you hear about us',
      rule: 'user_only',
      answerType: 'single_select',
      exemplars: ['How did you hear about us?', 'How did you hear about this job?', 'Source'],
      lexicon: {
        phrases: [
          '\\bhow did you (hear|learn|find out) (about|of)\\b',
          '\\bwhere did you (hear|learn|find out) about\\b',
          '\\bhow did you find (us|this|our)\\b',
          '^(application |referral |candidate )?source$',
        ],
      },
    },
  ],
);

/** Company-specific facts: never reused from another application, always asked. */
export const PER_COMPANY = group(
  { risk: 'standard', sensitivity: 'S1', rule: 'user_only', reuse: 'per_company' },
  [
    {
      key: 'previously_employed_here',
      label: 'Previously worked for this company',
      answerType: 'yes_no',
      exemplars: [
        'Have you ever worked for this company before?',
        'Have you previously been employed by us?',
      ],
      lexicon: {
        phrases: [
          '\\b(ever|previously) (worked|been employed) (for|at|by)\\b',
          '\\b(former|previous|past) employee\\b',
          '\\bworked (for|at|with) (us|this company) (before|previously)\\b',
        ],
      },
    },
    {
      key: 'previously_applied',
      label: 'Previously applied here',
      answerType: 'yes_no',
      exemplars: ['Have you applied to this company before?'],
      lexicon: {
        phrases: [
          '\\b(previously|ever) applied\\b',
          '\\bapplied (to|with|at) (us|this company|our company)? ?(before|previously|in the past)\\b',
        ],
      },
    },
    {
      key: 'referral_name',
      label: 'Referring employee',
      answerType: 'text',
      exemplars: ['Who referred you?', 'Were you referred by a current employee? If so, who?'],
      lexicon: {
        phrases: ['\\breferr(ed|al|er)\\b'],
        overrides: ['how_did_you_hear', 'legal_name', 'email'],
      },
    },
    {
      key: 'relatives_at_company',
      label: 'Relatives working at the company',
      answerType: 'yes_no',
      exemplars: ['Do you have any relatives currently employed by the company?'],
      lexicon: {
        phrases: ['\\b(relatives?|family members?|related to (anyone|an employee|someone))\\b'],
      },
    },
    {
      key: 'onsite_commitment',
      label: 'Able to work onsite as required',
      answerType: 'yes_no',
      exemplars: [
        'Are you able to work from our office three days a week?',
        'This role is onsite. Are you able to commute to the office?',
      ],
      lexicon: {
        phrases: [
          '\\b(work|come|be) (in|into|from) (the|our) office\\b',
          '\\b(commute|in office|on ?site) \\w+ days?\\b',
          '\\bable to (work )?(on ?site|in person|commute)\\b',
          '\\bdays (a|per) week (in|at) (the|our) office\\b',
        ],
        overrides: ['remote_preference', 'current_location'],
      },
    },
  ],
);
