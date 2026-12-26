/** Attestations and consents. Risky: the user must make each choice themselves (user_only). */
import { group } from './define.js';

export const ATTESTATIONS = group(
  { risk: 'risky', sensitivity: 'S1', rule: 'user_only', reuse: 'global' },
  [
    {
      key: 'ai_use_attestation',
      certifies: 'application',
      label: 'AI use attestation',
      answerType: 'yes_no',
      exemplars: [
        'Did you use AI tools to complete this application?',
        'I confirm I have read and agree to the AI usage policy',
      ],
      lexicon: {
        phrases: [
          '\\b(ai|artificial intelligence|chat ?gpt|generative ai|llms?)\\b.*\\b(policy|guidelines)\\b',
          '\\bdid you use\\b.*\\b(ai|artificial intelligence|chat ?gpt|llms?)\\b',
          '\\b(ai|artificial intelligence|chat ?gpt|llms?)\\b.*\\bto (complete|write|prepare|assist with|help with) (this|your) (application|responses|answers)\\b',
          '\\b(ai|chat ?gpt|llm) (generated|assisted|written)\\b',
        ],
      },
    },
    {
      key: 'accuracy_attestation',
      certifies: 'application',
      label: 'Information is true and complete',
      answerType: 'yes_no',
      exemplars: [
        'I certify that the information provided in this application is true and complete',
      ],
      lexicon: {
        phrases: [
          '\\b(i |hereby )?certify\\b',
          '\\b(true|accurate),? (correct )?and complete\\b',
          '\\bmisrepresentation\\b',
          '\\bfalsification\\b',
        ],
      },
    },
    {
      key: 'privacy_consent',
      label: 'Privacy notice acknowledgement',
      answerType: 'yes_no',
      exemplars: [
        'I acknowledge that I have read the Applicant Privacy Notice',
        'Do you consent to the processing of your personal data?',
      ],
      lexicon: {
        phrases: [
          '\\bprivacy (notice|policy|statement)\\b',
          '\\b(processing|process|retention) of (my|your) (personal )?(data|information)\\b',
          '\\bgdpr\\b',
          '\\bpersonal data\\b',
        ],
        overrides: ['accuracy_attestation'],
      },
    },
    {
      key: 'sms_consent',
      label: 'Consent to text messages',
      answerType: 'yes_no',
      exemplars: ['Do you consent to receive text messages about your application?'],
      lexicon: {
        phrases: [
          '\\btext messages?\\b',
          '\\bsms\\b',
          '\\btexts? (from|about)\\b',
          '\\btext you\\b',
        ],
        overrides: ['phone', 'privacy_consent'],
      },
    },
    {
      key: 'future_opportunities_consent',
      label: 'Consider for future roles',
      answerType: 'yes_no',
      exemplars: [
        'May we keep your information on file for future opportunities?',
        'Would you like to be considered for other roles?',
      ],
      lexicon: {
        phrases: [
          '\\bfuture (job |career |employment )?(opportunities|openings|roles|positions)\\b',
          '\\b(other|similar) (roles|positions|opportunities)\\b',
          '\\b(keep|retain) (your|my) (information|application|resume|cv) on file\\b',
        ],
        overrides: ['privacy_consent'],
      },
    },
  ],
);
