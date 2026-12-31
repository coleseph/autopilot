// Fake answers for the review routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

/** One application ready for review, cited by real facts; the veteran answer is S3 and has no value. */
export const REVIEW = {
  applicationId: ID,
  state: 'awaiting_review',
  draftVersion: 3,
  posting: {
    title: 'Backend Engineer',
    company: 'Example Co',
    requirements: ['PostgreSQL', 'on-call', 'Kubernetes'],
  },
  resume: {
    sections: [
      {
        roleId: 'role-1',
        header: {
          title: 'Software Engineer',
          employer: 'Acme',
          startDate: '2021-03-01',
          endDate: null,
          isCurrent: true,
        },
        bullets: [
          {
            text: 'Moved the orders database to PostgreSQL with no downtime.',
            factIds: ['fact-1'],
          },
          { text: 'Joined the on-call rotation for the payments service.', factIds: ['fact-2'] },
        ],
      },
    ],
    skills: ['PostgreSQL'],
  },
  coverLetter: null,
  context: {
    facts: [
      {
        id: 'fact-1',
        itemId: 'role-1',
        text: 'Migrated the orders database to PostgreSQL with no downtime.',
        metricValue: null,
        tools: ['PostgreSQL'],
      },
      {
        id: 'fact-2',
        itemId: 'role-1',
        text: 'Part of the on-call rotation for the payments service.',
        metricValue: null,
        tools: [],
      },
    ],
    roles: [
      {
        id: 'role-1',
        title: 'Software Engineer',
        employer: 'Acme',
        startDate: '2021-03-01',
        endDate: null,
        isCurrent: true,
      },
    ],
    userSkills: ['PostgreSQL'],
    postingTerms: ['PostgreSQL', 'on-call', 'Kubernetes'],
    bannedPhrases: ['rockstar'],
    voice: null,
  },
  answers: [
    {
      fieldLabel: 'Are you authorized to work in the US?',
      source: 'bank',
      value: 'Yes',
      sensitive: false,
      factIds: [],
    },
    { fieldLabel: 'Veteran status', source: 'bank', value: null, sensitive: true, factIds: [] },
  ],
};

/** "fixture pdf resume" as bytes, with its real SHA-256. */
export const RESUME_FILE_ANSWER = {
  filename: 'resume.pdf',
  mimeType: 'application/pdf',
  sha256: '0d94652f2060e34b1426a1d7033e3156e33623489863be031da8e7cb90c193c4',
  size: 18,
  contentBase64: 'Zml4dHVyZSBwZGYgcmVzdW1l',
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^GET \/v1\/applications\/[^/]+\/review$/u, REVIEW],
  [/^PUT \/v1\/applications\/[^/]+\/review\/draft$/u, { version: 4, state: 'awaiting_review' }],
  [/^POST \/v1\/applications\/[^/]+\/review\/approve-cover$/u, { firstApprovalPending: false }],
  [
    /^POST \/v1\/applications\/[^/]+\/review\/approve$/u,
    { state: 'approved', approvedAt: '2026-12-19T10:00:00.000Z' },
  ],
  [
    /^POST \/v1\/applications\/[^/]+\/review\/send$/u,
    { state: 'submitted', sentAt: '2026-12-31T10:00:00.000Z' },
  ],
  [/^POST \/v1\/applications\/[^/]+\/review\/skip$/u, { state: 'skipped' }],
  [/^GET \/v1\/applications\/[^/]+\/review\/resume$/u, RESUME_FILE_ANSWER],
];
