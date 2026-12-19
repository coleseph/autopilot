/** Background and experience. Answers are the user's own or composed from facts with provenance. */
import { group } from './define.js';

export const EXPERIENCE = group(
  { risk: 'standard', sensitivity: 'S1', rule: 'user_only', reuse: 'global' },
  [
    {
      key: 'years_experience',
      label: 'Years of professional experience',
      answerType: 'number',
      exemplars: [
        'How many years of professional experience do you have?',
        'Total years of experience',
      ],
      lexicon: {
        phrases: [
          '\\byears of (total |professional |relevant |work |industry |full time )?(work )?experience( do you have)?( in total)?$',
          '^(total )?years of experience$',
          '\\bhow many years (have you been working|of experience do you have)$',
          '\\bhow long have you been working( professionally)?$',
        ],
      },
    },
    {
      key: 'years_experience_skill',
      label: 'Years of experience with a skill',
      answerType: 'number',
      exemplars: [
        'How many years of experience do you have with Python?',
        'Years of experience in data engineering',
      ],
      lexicon: {
        phrases: [
          '\\byears (of )?(hands on |professional |relevant )?experience (do you have )?(with|in|using|working with|building|leading|managing)\\b',
          '\\bhow many years have you (worked|been working) (with|in|on)\\b',
          '\\bhow many years have you (used|managed|led|built)\\b',
        ],
        overrides: ['years_experience'],
      },
    },
    {
      key: 'has_skill_experience',
      label: 'Has experience with a skill (yes/no)',
      answerType: 'yes_no',
      exemplars: [
        'Do you have experience with Kubernetes?',
        'Have you worked with React in a production environment?',
      ],
      lexicon: {
        phrases: [
          '^(do|have) you (have )?(any )?(professional |hands on |prior |previous )?experience (with|in|using|working with|building)\\b',
          '^have you (ever )?(worked with|used|built|managed|deployed|led)\\b',
        ],
        unless: ['^have you (ever )?(worked|been employed) (for|at|by)\\b', 'clearance', 'sponsor'],
      },
    },
    {
      key: 'education_degree',
      label: 'Highest degree',
      answerType: 'single_select',
      exemplars: [
        'Highest level of education',
        'Degree',
        'What is the highest degree you have completed?',
      ],
      lexicon: {
        phrases: [
          '\\bhighest (level of )?(education|degree)\\b',
          '^degree( type| level)?$',
          '\\bdegree (have you )?(completed|obtained|earned)\\b',
          '\\beducation level\\b',
        ],
      },
    },
    {
      key: 'education_school',
      label: 'School',
      answerType: 'text',
      exemplars: ['School', 'University', 'Which university did you attend?'],
      lexicon: {
        phrases: [
          '^(school|university|college|institution)( name)?$',
          '\\b(school|university|college) (did you|you) attend',
          '\\bname of (your )?(school|university|college)\\b',
        ],
      },
    },
    {
      key: 'education_field',
      label: 'Field of study',
      answerType: 'text',
      exemplars: ['Discipline', 'Major', 'Field of study'],
      lexicon: {
        phrases: [
          '^(discipline|major|field of study|area of study|concentration)$',
          '\\bwhat did you (study|major in)\\b',
          '\\b(field|area) of study\\b',
        ],
      },
    },
    {
      key: 'graduation_date',
      label: 'Graduation date',
      answerType: 'date',
      exemplars: ['Graduation date', 'Expected graduation year'],
      lexicon: { phrases: ['\\bgraduat(ion|e|ed)( date| year)?\\b'], unless: ['degree'] },
    },
    {
      key: 'gpa',
      label: 'GPA',
      answerType: 'number',
      exemplars: ['GPA', 'What was your cumulative GPA?'],
      lexicon: {
        phrases: ['\\bgpa\\b', '\\bgrade point average\\b'],
        overrides: ['graduation_date'],
      },
    },
    {
      key: 'current_employer',
      label: 'Current or most recent employer',
      answerType: 'text',
      exemplars: ['Current company', 'Current employer', 'Most recent employer'],
      lexicon: {
        phrases: [
          '\\b(current|most recent|present|latest) (company|employer|organi[sz]ation)\\b',
          '\\bwhere do you (currently )?work\\b',
          '\\bwho is your (current )?employer\\b',
        ],
      },
    },
    {
      key: 'current_title',
      label: 'Current or most recent title',
      answerType: 'text',
      exemplars: ['Current title', 'Current job title', 'Most recent job title'],
      lexicon: {
        phrases: [
          '\\b(current|most recent|present|latest) (job )?(title|role|position)\\b',
          '\\bwhat is your (current )?(job )?title\\b',
        ],
      },
    },
    {
      key: 'currently_employed',
      label: 'Currently employed',
      answerType: 'yes_no',
      exemplars: ['Are you currently employed?'],
      lexicon: { phrases: ['\\bare you (currently|presently) (employed|working)\\b'] },
    },
    {
      key: 'languages_spoken',
      label: 'Languages spoken',
      answerType: 'multi_select',
      exemplars: ['What languages do you speak?', 'Language proficiency'],
      lexicon: {
        phrases: [
          '\\blanguages? (do you )?(speak|spoken)\\b',
          '\\b(spoken|foreign|human) languages?\\b',
          '\\blanguage proficienc',
          '\\bfluent in\\b',
          '\\bspeak (fluent |any )?\\w+\\b.*\\b(fluently|language)\\b',
        ],
        unless: ['programming', 'coding', 'scripting', 'query'],
      },
    },
    {
      key: 'certifications',
      label: 'Certifications',
      answerType: 'long_text',
      exemplars: [
        'List any relevant certifications',
        'Do you hold any professional certifications?',
      ],
      lexicon: {
        phrases: ['\\bcertifications?\\b', '\\blicen[cs]es? (or|and) certifications?\\b'],
        unless: ['certify that', 'i certify', 'hereby certify'],
      },
    },
  ],
);

/** Free-text prompts. Composed from facts (provenance validator) or the user's saved text. */
export const FREE_TEXT = group(
  { risk: 'standard', sensitivity: 'S1', rule: 'profile_overridable', reuse: 'global' },
  [
    {
      key: 'why_this_role',
      label: 'Why this company or role',
      answerType: 'long_text',
      exemplars: [
        'Why do you want to work here?',
        'Why are you interested in this role?',
        'What excites you about joining our team?',
      ],
      lexicon: {
        phrases: [
          '\\bwhy (do you want|would you like|are you interested|are you applying|did you apply|this (role|company|position|team))\\b',
          '\\bwhat (excites|interests|attracts|draws) you\\b',
          '\\bwhy (us|our company|join|the company)\\b',
          '\\binterest(ed)? in (joining|working (at|for|with)|this (role|position|company))\\b',
        ],
      },
    },
    {
      key: 'additional_information',
      label: 'Anything else to share',
      answerType: 'long_text',
      exemplars: ['Additional information', 'Is there anything else you would like us to know?'],
      lexicon: {
        phrases: [
          '^additional (information|info|comments|details)$',
          '\\banything else (you would|you d|youd) like (us|to)\\b',
          '\\banything else (we should|you want us to) know\\b',
          '\\bis there anything else\\b',
        ],
      },
    },
    {
      key: 'describe_project',
      label: 'A project you are proud of',
      rule: 'user_only',
      answerType: 'long_text',
      exemplars: [
        'Tell us about a project you are proud of',
        'Describe a technically challenging project you worked on',
      ],
      lexicon: {
        phrases: [
          '\\b(tell us|describe|share|walk us through)\\b.*\\bproject\\b',
          '\\bproject (you are|youre) (most )?proud of\\b',
        ],
      },
    },
  ],
);
