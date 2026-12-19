/** In-memory interview source for browser tests. Registered only under the test-session flag. */
import type { InterviewItem, InterviewSource } from './source.js';

const item = (n: number, rest: Partial<InterviewItem>): InterviewItem => ({
  id: `60000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  applicationId: `50000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  company: `Example ${String.fromCharCode(64 + n)} Co`,
  title: 'Backend Engineer',
  scheduledAt: null,
  interviewEnded: false,
  thankYouSent: false,
  replyBy: null,
  hasSchedulingLink: true,
  schedulingUrl: 'https://calendly.com/recruiting/30min',
  provider: 'calendly',
  senderVerified: true,
  ...rest,
});

export const FIXTURE_INTERVIEWS: readonly InterviewItem[] = [
  item(1, { replyBy: '2026-12-22' }),
  item(2, { schedulingUrl: null, provider: null, hasSchedulingLink: false }),
  item(3, { senderVerified: false }),
  item(4, { scheduledAt: '2026-12-30T15:00:00.000Z' }),
  item(5, { scheduledAt: '2026-12-10T15:00:00.000Z', interviewEnded: true }),
];

export function createFixtureInterviewSource(): InterviewSource {
  return { list: () => Promise.resolve([...FIXTURE_INTERVIEWS]) };
}
