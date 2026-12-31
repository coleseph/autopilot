// Fake answers for the Interviews and prep routes (T-905). Each section keeps its own, and `index.ts` collects them.
import { ID } from './shared.js';

const STORY = {
  id: ID,
  title: 'Latency work',
  competencies: [],
  situation: null,
  task: null,
  action: 'Cut p99 latency.',
  result: null,
  factIds: [ID],
  facts: [{ id: ID, text: 'Cut p99 latency by 40%' }],
  edited: true,
};
const PACK = {
  itemId: ID,
  applicationId: ID,
  status: 'ready',
  stage: 'unknown',
  questions: [],
  asks: [],
  gaps: [],
  stories: [STORY],
  storiesOutcome: 'ok',
  brief: { status: 'ready', claims: [], sources: [] },
  updatedAt: '2026-12-19T00:00:00.000Z',
};

export const fakeAnswers: readonly [RegExp, unknown][] = [
  [
    /^GET \/v1\/interviews$/u,
    {
      items: [
        {
          id: ID,
          applicationId: null,
          schedulingUrl: null,
          provider: null,
          senderVerified: true,
          replyBy: null,
          scheduledAt: null,
          thankYouSentAt: null,
          status: 'to_schedule',
          createdAt: '2026-12-19T00:00:00.000Z',
          timeZone: null,
        },
      ],
      nextCursor: null,
    },
  ],
  [
    /^POST \/v1\/interviews\/[^/]+\/(schedule|thank-you|dismiss)$/u,
    { itemId: ID, status: 'scheduled' },
  ],
  [/^GET \/v1\/interviews\/[^/]+\/prep-pack$/u, PACK],
  [/^POST \/v1\/interviews\/[^/]+\/prep-pack$/u, { itemId: ID, status: 'building' }],
  [/^PATCH \/v1\/stories\/[^/]+$/u, STORY],
  [/^POST \/v1\/stories\/[^/]+\/hide$/u, { storyId: ID, hidden: true }],
];
