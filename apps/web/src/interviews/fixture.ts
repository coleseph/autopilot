/** In-memory interview source for browser tests. Registered only under the test-session flag. */
import type { InterviewItem } from '@autopilot/contracts';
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
  ...rest,
});

export const FIXTURE_INTERVIEWS: readonly InterviewItem[] = [
  item(1, { replyBy: '2026-12-22T23:59:59.000Z' }),
  item(2, { schedulingUrl: null, provider: null }),
  item(3, { senderVerified: false, schedulingUrl: null, provider: null }),
  item(4, { status: 'scheduled', scheduledAt: '2099-12-30T15:00:00.000Z' }),
  item(5, { status: 'scheduled', scheduledAt: '2026-12-10T15:00:00.000Z' }),
];

export function createFixtureInterviewSource(): InterviewSource {
  return { list: () => Promise.resolve([...FIXTURE_INTERVIEWS]) };
}
