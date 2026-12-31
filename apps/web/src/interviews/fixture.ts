/** In-memory interview source for browser tests. Registered only under the test-session flag. */
import type { InterviewItem, PrepPack } from '@autopilot/contracts';
import type { InterviewSource } from './source.js';

const item = (n: number, rest: Partial<InterviewItem>): InterviewItem => ({
  id: `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  applicationId: `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  schedulingUrl: 'https://calendly.com/recruiting/30min',
  provider: 'calendly',
  senderVerified: true,
  replyBy: null,
  scheduledAt: null,
  thankYouSentAt: null,
  status: 'to_schedule',
  createdAt: '2026-12-15T09:00:00.000Z',
  timeZone: null,
  ...rest,
});

export const FIXTURE_INTERVIEWS: readonly InterviewItem[] = [
  item(1, { replyBy: '2026-12-22T23:59:59.000Z' }),
  item(2, { schedulingUrl: null, provider: null }),
  item(3, { senderVerified: false, schedulingUrl: null, provider: null }),
  item(4, {
    status: 'scheduled',
    scheduledAt: '2099-12-30T15:00:00.000Z',
    kind: 'one_way_video',
    kindSource: 'suggested',
  }),
  item(5, { status: 'scheduled', scheduledAt: '2026-12-10T15:00:00.000Z' }),
  // The matcher was not sure which application this is (T-847 AC 1).
  item(6, { applicationId: null, schedulingUrl: null, provider: null }),
];

export function createFixtureInterviewSource(): InterviewSource {
  return {
    list: () => Promise.resolve([...FIXTURE_INTERVIEWS]),
    prepPack: (itemId) => Promise.resolve(fixturePrepPack(itemId)),
  };
}

const fixtureId = (prefix: string, n: number): string =>
  `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A built pack for the first item: two stories (one edited), gaps, asks and a brief. */
export const FIXTURE_PREP_PACK: PrepPack = {
  itemId: fixtureId('60000000', 1),
  applicationId: fixtureId('50000000', 1),
  status: 'ready',
  stage: 'technical',
  questions: [
    {
      id: fixtureId('70000000', 1),
      text: 'Tell me about a time you debugged a production incident under pressure.',
      kind: 'behavioral',
      competencies: ['ownership', 'technical_depth'],
      storyIds: [fixtureId('80000000', 1)],
    },
    {
      id: fixtureId('70000000', 2),
      text: 'Tell me about a time you disagreed with a teammate. How did you resolve it?',
      kind: 'behavioral',
      competencies: ['conflict'],
      storyIds: [],
    },
    {
      id: fixtureId('70000000', 3),
      text: 'Walk me through a project where you used Kafka. What would you do differently?',
      kind: 'role',
      competencies: ['technical_depth'],
      storyIds: [fixtureId('80000000', 2)],
    },
  ],
  asks: [
    {
      key: 'ask:common-ask-01',
      text: 'What does success look like in this role in the first 90 days?',
    },
    { key: 'ask:swe-ask-02', text: 'How does the team handle on-call?' },
  ],
  gaps: [
    { kind: 'requirement_unmet', requirementId: fixtureId('90000000', 1), term: 'Terraform' },
    { kind: 'question_unanswered', questionId: fixtureId('70000000', 2) },
    { kind: 'no_result', storyId: fixtureId('80000000', 2) },
  ],
  stories: [
    {
      id: fixtureId('80000000', 1),
      title: 'Checkout latency',
      competencies: ['technical_depth', 'ownership'],
      situation: null,
      task: null,
      action: 'Reduced p95 checkout latency by moving hot reads to a Redis cache.',
      result: 'p95 checkout latency fell by 40%.',
      factIds: [fixtureId('a0000000', 1)],
      facts: [
        {
          id: fixtureId('a0000000', 1),
          text: 'Reduced p95 checkout latency by 40% by moving hot reads to a Redis cache',
        },
      ],
      edited: false,
    },
    {
      id: fixtureId('80000000', 2),
      title: 'Monolith to Go services',
      competencies: ['leadership'],
      situation: null,
      task: null,
      action: 'I led the move of 12 services to Go and Kafka consumers.',
      result: null,
      factIds: [fixtureId('a0000000', 2)],
      facts: [
        {
          id: fixtureId('a0000000', 2),
          text: 'Led the migration of 12 services from a monolith to Go and Kafka consumers',
        },
      ],
      edited: true,
    },
  ],
  storiesOutcome: 'ok',
  brief: {
    status: 'ready',
    claims: [
      {
        text: 'Initech builds payroll software for small businesses.',
        sourceIds: ['s1'],
        topic: 'product',
      },
      {
        text: 'The platform team runs Go services on Postgres and Kafka.',
        sourceIds: ['s1', 's6'],
        topic: 'stack',
      },
    ],
    sources: [
      {
        id: 's1',
        kind: 'posting',
        title: 'Senior Backend Engineer',
        url: 'https://boards.example/initech/1',
      },
      { id: 's6', kind: 'company', title: 'Initech', url: 'https://initech.example' },
    ],
  },
  updatedAt: '2026-12-18T10:00:00.000Z',
};

const emptyPack = (itemId: string, status: PrepPack['status']): PrepPack => ({
  ...FIXTURE_PREP_PACK,
  itemId,
  status,
  stage: 'unknown',
  questions: [],
  asks: [],
  gaps: [],
  stories: [],
  storiesOutcome: null,
  brief: { status: null, claims: [], sources: [] },
  updatedAt: null,
});

/** Item 1 has a built pack, item 2 is being rebuilt, the rest have none yet. */
export function fixturePrepPack(itemId: string): PrepPack | null {
  if (itemId === FIXTURE_PREP_PACK.itemId) return FIXTURE_PREP_PACK;
  if (!FIXTURE_INTERVIEWS.some((i) => i.id === itemId)) return null;
  return emptyPack(itemId, itemId === fixtureId('60000000', 2) ? 'building' : 'none');
}
