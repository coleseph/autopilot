/** Identity, contact and documents. Values live on the account (T-202 account_only). */
import { group } from './define.js';

export const IDENTITY = group(
  { risk: 'standard', sensitivity: 'S2', rule: 'account_only', reuse: 'global' },
  [
    {
      key: 'first_name',
      label: 'First name',
      answerType: 'text',
      exemplars: ['First name', 'Legal first name', 'Given name'],
      lexicon: {
        phrases: ['\\b(legal )?first name\\b', '\\bgiven name\\b', '^forename$'],
        unless: ['preferred', 'nick'],
      },
    },
    {
      key: 'last_name',
      label: 'Last name',
      answerType: 'text',
      exemplars: ['Last name', 'Surname', 'Family name'],
      lexicon: { phrases: ['\\b(legal )?last name\\b', '\\bsurname\\b', '\\bfamily name\\b'] },
    },
    {
      key: 'legal_name',
      label: 'Full legal name',
      answerType: 'text',
      exemplars: ['Full name', 'Name', 'Full legal name'],
      lexicon: {
        phrases: [
          '^(your )?(full |legal |full legal )?name$',
          '\\bfull (legal )?name\\b',
          '^legal name\\b',
        ],
        unless: ['preferred', 'company', 'school', '\\breferr', 'manager', 'reference'],
      },
    },
    {
      key: 'preferred_name',
      label: 'Preferred name',
      sensitivity: 'S1',
      answerType: 'text',
      exemplars: ['Preferred first name', 'Preferred name', 'What name do you go by'],
      lexicon: {
        phrases: [
          '\\bpreferred (first )?name\\b',
          '\\bnickname\\b',
          '\\bname (do|would) you (like to )?(go by|prefer)\\b',
          '\\b(like us to|should we) call you\\b',
        ],
        overrides: ['first_name', 'legal_name'],
      },
    },
    {
      key: 'pronouns',
      label: 'Pronouns',
      risk: 'risky',
      answerType: 'single_select',
      exemplars: ['Pronouns', 'What are your pronouns'],
      lexicon: { phrases: ['\\bpronouns?\\b'] },
    },
    {
      key: 'email',
      label: 'Email address',
      answerType: 'email',
      exemplars: ['Email', 'Email address', 'Personal email'],
      lexicon: {
        phrases: ['^(your |personal |preferred )?e ?mail( address)?$', '\\bemail address\\b'],
        unless: ['consent', 'receive', 'subscribe', 'marketing', 'newsletter', '\\breferr'],
      },
    },
    {
      key: 'phone',
      label: 'Phone number',
      answerType: 'phone',
      exemplars: ['Phone', 'Phone number', 'Mobile number'],
      lexicon: {
        phrases: [
          '^(your )?(mobile |cell |home |contact )?(phone|telephone)( number)?$',
          '\\b(phone|mobile|cell|telephone) number\\b',
        ],
        unless: ['text message', '\\bsms\\b', 'consent', '\\breferr'],
      },
    },
    {
      key: 'address',
      label: 'Street address',
      answerType: 'text',
      exemplars: ['Street address', 'Home address', 'Mailing address'],
      lexicon: {
        phrases: [
          '\\b(street|home|mailing|residential|postal) address\\b',
          '^address( line 1)?$',
          '^address line \\d$',
        ],
        unless: ['email', 'ip address'],
      },
    },
    {
      key: 'current_location',
      label: 'Current location',
      sensitivity: 'S1',
      answerType: 'text',
      exemplars: ['Location', 'Current location', 'Where are you currently based', 'City'],
      lexicon: {
        phrases: [
          '^(current )?location( city)?$',
          '^(current )?city( and state| state)?$',
          '\\bcurrent (city|location)\\b',
          '\\bwhere are you (currently )?(based|located|living)\\b',
          '\\bwhat city (and state )?do you (currently )?(live|reside) in\\b',
          '\\bcity (and|or) (state|country) (of|where) (you )?(residence|live|reside)\\b',
        ],
        unless: ['relocat', 'office', 'prefer'],
      },
    },
    {
      key: 'linkedin_url',
      label: 'LinkedIn profile',
      sensitivity: 'S1',
      answerType: 'url',
      exemplars: ['LinkedIn profile', 'LinkedIn URL'],
      lexicon: { phrases: ['\\blinked ?in\\b'] },
    },
    {
      key: 'github_url',
      label: 'GitHub profile',
      sensitivity: 'S1',
      answerType: 'url',
      exemplars: ['GitHub profile', 'GitHub URL'],
      lexicon: { phrases: ['\\bgit ?hub\\b', '\\bgitlab\\b'], overrides: ['portfolio_url'] },
    },
    {
      key: 'portfolio_url',
      label: 'Website or portfolio',
      sensitivity: 'S1',
      answerType: 'url',
      exemplars: ['Website', 'Portfolio', 'Personal website', 'Other website'],
      lexicon: {
        phrases: [
          '^(personal |other )?(web ?site|portfolio)( url| link)?$',
          '\\b(personal website|portfolio (url|link|website))\\b',
          '^(website|portfolio) or (portfolio|website)\\b',
        ],
      },
    },
    {
      key: 'resume',
      label: 'Resume',
      sensitivity: 'S1',
      rule: 'profile_overridable',
      answerType: 'file',
      exemplars: ['Resume', 'Resume/CV', 'Upload your resume'],
      lexicon: {
        phrases: ['\\bresume\\b', '^cv$', '\\bcurriculum vitae\\b', '\\bupload (your )?cv\\b'],
        unless: ['cover letter'],
      },
    },
    {
      key: 'cover_letter_template',
      label: 'Cover letter',
      sensitivity: 'S1',
      rule: 'profile_overridable',
      answerType: 'long_text',
      exemplars: ['Cover letter', 'Upload a cover letter'],
      lexicon: {
        phrases: [
          '\\bcover letter\\b',
          '\\bletter of (interest|motivation)\\b',
          '\\bmotivation letter\\b',
        ],
        overrides: ['resume'],
      },
    },
  ],
);
