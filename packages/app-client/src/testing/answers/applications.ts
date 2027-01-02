// Fake answers for the Applications routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

const ITEM = {
  id: ID,
  title: 'Engineer',
  company: 'Acme',
  profile: 'Backend',
  state: 'submitted',
  lane: 'one_tap',
  updatedAt: '2026-12-19T10:00:00.000Z',
  strength: 80,
  ready: false,
};

export const RECEIPT_ANSWER = {
  orgName: 'Acme',
  jobTitle: 'Engineer',
  sentAt: '2026-12-31T10:00:00.000Z',
  sentBy: 'you',
  sharedFields: ['Full name', 'resume.pdf'],
  openedOn: [],
  withdrawnAt: null,
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [/^POST \/v1\/applications\/[^/]+\/mark-sent$/u, { state: 'submitted' }],
  [/^POST \/v1\/applications\/[^/]+\/undo-submit$/u, { state: 'awaiting_review' }],
  [/^GET \/v1\/applications$/u, { items: [ITEM], nextCursor: null }],
  [
    /^GET \/v1\/applications\/ready$/u,
    {
      items: [
        {
          applicationId: ID,
          title: 'Engineer',
          company: 'Acme',
          approvedAt: '2026-12-19T09:00:00.000Z',
        },
      ],
    },
  ],
  [
    /^GET \/v1\/applications\/[^/]+$/u,
    {
      ...ITEM,
      strengthParts: [{ key: 'compFit', score: 70 }],
      timeline: [{ at: ITEM.updatedAt, fromState: null, toState: 'queued', actor: 'system' }],
      emails: [{ id: ID, category: 'rejection', receivedAt: null }],
      postingUnderReview: false,
    },
  ],
  [/^GET \/v1\/applications\/[^/]+\/receipt$/u, RECEIPT_ANSWER],
  [
    /^POST \/v1\/applications\/[^/]+\/withdraw$/u,
    { state: 'withdrawn', withdrawnAt: '2026-12-31T11:00:00.000Z' },
  ],
];
