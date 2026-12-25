/**
 * Interview queue scenarios (T-927): one item in each bucket, and an empty queue. The times are
 * far from any real clock (2020 and 2099) so the buckets and reminders do not change from day to
 * day, and no reply-by is set for the same reason.
 */
import type { InterviewItem } from '@autopilot/contracts';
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

export const INTERVIEW_SCENARIOS = [interviewsQueue, interviewsEmpty] as const;
