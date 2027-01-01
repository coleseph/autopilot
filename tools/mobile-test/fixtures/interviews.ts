/**
 * Interview queue scenarios (T-927): one item in each bucket, and an empty queue. The times are
 * far from any real clock (2020 and 2099) so the buckets and reminders do not change from day to
 * day, and no reply-by is set for the same reason.
 */
import type { InterviewItem, PrepPack } from '@autopilot/contracts';
import { fail, defineScenario } from '../fake-api/types.js';
import { seeded } from './build.js';

function queue(seed: number): InterviewItem[] {
  const s = seeded(seed);
  const base = {
    applicationId: null,
    senderVerified: true,
    replyBy: null,
    thankYouSentAt: null,
    createdAt: s.iso(600),
    timeZone: null,
  } as const;
  return [
    {
      ...base,
      id: s.id(),
      schedulingUrl: 'https://calendly.com/example/interview',
      provider: 'calendly',
      scheduledAt: null,
      status: 'to_schedule',
    },
    {
      ...base,
      id: s.id(),
      schedulingUrl: null,
      provider: null,
      scheduledAt: '2099-03-02T15:00:00.000Z',
      status: 'scheduled',
    },
    {
      ...base,
      id: s.id(),
      schedulingUrl: null,
      provider: null,
      scheduledAt: '2020-03-02T15:00:00.000Z',
      status: 'scheduled',
    },
  ];
}

const find = (items: InterviewItem[], id: string) => items.find((i) => i.id === id);

export const interviewsQueue = defineScenario({
  name: 'interviews.queue',
  state: () => ({ items: queue(5) }),
  handlers: {
    'interviews.list': (_req, state) => ({
      items: state.items.filter((i) => i.status !== 'dismissed'),
      nextCursor: null,
    }),
    // T-847 AC 1: an unlinked item asks which application it is, and reads the list to offer.
    'applications.list': { items: [], nextCursor: null, total: 0 },
    'interviews.schedule': (req, state) => {
      const item = find(state.items, req.params.itemId);
      if (!item) return fail('not_found');
      item.scheduledAt = req.body.scheduledAt;
      item.status = 'scheduled';
      return { itemId: item.id, status: item.status };
    },
    'interviews.thankYou': (req, state) => {
      const item = find(state.items, req.params.itemId);
      if (!item) return fail('not_found');
      item.thankYouSentAt = '2027-01-15T12:00:00.000Z';
      item.status = 'done';
      return { itemId: item.id, status: item.status };
    },
    'interviews.dismiss': (req, state) => {
      const item = find(state.items, req.params.itemId);
      if (!item) return fail('not_found');
      item.status = 'dismissed';
      return { itemId: item.id, status: item.status };
    },
  },
});

export const interviewsEmpty = defineScenario({
  name: 'interviews.empty',
  state: () => ({}),
  handlers: { 'interviews.list': { items: [], nextCursor: null } },
});

function prepPack(itemId: string): PrepPack {
  const s = seeded(7);
  s.id();
  const [story, fact, question, application] = [s.id(), s.id(), s.id(), s.id()];
  return {
    itemId,
    applicationId: application,
    status: 'ready',
    stage: 'unknown',
    questions: [
      {
        id: question,
        text: 'Tell me about a time you owned a project end to end.',
        kind: 'behavioral',
        competencies: ['ownership'],
        storyIds: [story],
      },
    ],
    asks: [{ key: 'team', text: 'How is the team organized?' }],
    gaps: [{ kind: 'no_result', storyId: story }],
    stories: [
      {
        id: story,
        title: 'Cut the build time',
        competencies: ['ownership'],
        situation: 'Builds took forty minutes.',
        task: null,
        action: 'I split the pipeline into parallel stages.',
        result: null,
        factIds: [fact],
        facts: [{ id: fact, text: 'Reduced CI time from 40 to 10 minutes' }],
        edited: false,
      },
    ],
    storiesOutcome: 'ok',
    brief: { status: null, claims: [], sources: [] },
    updatedAt: s.iso(30),
  };
}

export const interviewsPrep = defineScenario({
  name: 'interviews.prep',
  state: () => ({}),
  handlers: { 'interviews.prepPack': (req) => prepPack(req.params.itemId) },
});

export const INTERVIEW_SCENARIOS = [interviewsQueue, interviewsEmpty, interviewsPrep] as const;
