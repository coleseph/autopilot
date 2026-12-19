/**
 * Labelled set for scheduling-link extraction (T-506 AC 1). Synthetic emails: each real provider
 * in several layouts (bare, trailing punctuation, tracking parameters, angle brackets, markdown,
 * several links), plus negatives (look-alike hosts, http, user-info tricks, assessment and
 * unsubscribe links, a lookalike path). `expected` is the exact list of normalized links.
 */
export interface LabelledCase {
  readonly id: string;
  readonly body: string;
  readonly expected: readonly string[];
}

const REAL: readonly { name: string; url: string; path: string }[] = [
  { name: 'calendly', url: 'https://calendly.com/jordan-recruiting/30min', path: '' },
  { name: 'calendly-sub', url: 'https://calendly.com/acme-talent/phone-screen/', path: '' },
  { name: 'goodtime', url: 'https://acme.goodtime.io/schedule/abc123XYZ', path: '' },
  { name: 'goodtime-self', url: 'https://app.goodtime.io/self-schedule/9f8e7d', path: '' },
  {
    name: 'greenhouse',
    url: 'https://app.greenhouse.io/interview_scheduling/4421/c0ffee',
    path: '',
  },
  { name: 'greenhouse-sched', url: 'https://scheduling.greenhouse.io/schedule/8841', path: '' },
  { name: 'cal', url: 'https://cal.com/sam-lee/intro-call', path: '' },
  { name: 'savvycal', url: 'https://savvycal.com/talent/acme', path: '' },
  { name: 'zcal', url: 'https://zcal.co/i/Xy12Ab', path: '' },
  { name: 'youcanbook', url: 'https://acme.youcanbook.me', path: '' },
  { name: 'gcal', url: 'https://calendar.app.google/Qw3rTy', path: '' },
  { name: 'modernloop', url: 'https://modernloop.io/s/abc-123', path: '' },
];

const LAYOUTS: readonly { name: string; wrap: (u: string) => string; suffix: string }[] = [
  { name: 'bare', wrap: (u) => `Please pick a time here: ${u}`, suffix: '' },
  { name: 'period', wrap: (u) => `You can book a slot at ${u}.`, suffix: '' },
  { name: 'paren', wrap: (u) => `Book a time (${u}) that works for you.`, suffix: '' },
  { name: 'angle', wrap: (u) => `Schedule your interview <${u}> by Friday`, suffix: '' },
  { name: 'markdown', wrap: (u) => `[Schedule your call](${u})`, suffix: '' },
  {
    name: 'tracking',
    wrap: (u) => `${u}${u.includes('?') ? '&' : '?'}utm_source=email&utm_medium=recruiting#slots`,
    suffix: '',
  },
];

function normalizedExpected(u: string): string {
  const url = new URL(u);
  const path =
    url.pathname.length > 1 && url.pathname.endsWith('/')
      ? url.pathname.slice(0, -1)
      : url.pathname;
  return `https://${url.hostname}${path}`;
}

export function labelledCases(): LabelledCase[] {
  const out: LabelledCase[] = [];
  for (const r of REAL)
    for (const l of LAYOUTS)
      out.push({
        id: `${r.name}-${l.name}`,
        body: `Hi Alex,\n\nThanks for applying. ${l.wrap(r.url)}\n\nBest,\nTalent team`,
        expected: [normalizedExpected(r.url)],
      });
  const a = REAL[0]?.url ?? '';
  const b = REAL[2]?.url ?? '';
  out.push({
    id: 'two-links-dedupe',
    body: `Option 1: ${a}\nOption 2: ${b}\nSame as option 1: ${a}?utm_campaign=x`,
    expected: [normalizedExpected(a), normalizedExpected(b)],
  });
  const negatives: [string, string][] = [
    ['lookalike-suffix', 'Book here https://calendly.com.evil.example/jordan/30min now'],
    ['lookalike-prefix', 'Book here https://notcalendly.com/jordan/30min now'],
    ['http', 'Book here http://calendly.com/jordan/30min now'],
    ['userinfo', 'Book here https://calendly.com@evil.example/jordan now'],
    ['userinfo-2', 'Book here https://calendly.com:pw@evil.example/x now'],
    ['port', 'Book here https://calendly.com:8443/jordan/30min now'],
    ['assessment', 'Take the test: https://app.hackerrank.com/tests/abc123'],
    ['unsubscribe', 'Unsubscribe: https://mail.acme.example/unsubscribe?u=1'],
    ['greenhouse-job', 'See the job: https://boards.greenhouse.io/acme/jobs/123'],
    ['no-link', 'Let us know your availability next week and we will send an invite.'],
    ['scheme-only', 'Visit https:// to book'],
    ['gcal-lookalike', 'https://calendar.google.example.com/book'],
  ];
  for (const [id, body] of negatives) out.push({ id: `neg-${id}`, body, expected: [] });
  return out;
}

export interface DeadlineCase {
  readonly id: string;
  readonly receivedAt: string;
  readonly body: string;
  readonly expected: string | null;
}

/** 2026-12-14 is a Monday. */
export const DEADLINE_CASES: readonly DeadlineCase[] = [
  {
    id: 'month-day',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'Please reply by December 18.',
    expected: '2026-12-18',
  },
  {
    id: 'month-day-year',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'Reply no later than Dec 20th, 2026 please',
    expected: '2026-12-20',
  },
  {
    id: 'iso',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'Book before 2026-12-22.',
    expected: '2026-12-22',
  },
  {
    id: 'weekday',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'Could you confirm by Friday?',
    expected: '2026-12-18',
  },
  {
    id: 'same-weekday-next-week',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'Please respond by Monday.',
    expected: '2026-12-21',
  },
  {
    id: 'eod',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'by end of day Thursday',
    expected: '2026-12-17',
  },
  {
    id: 'within-days',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'This link expires within 3 days.',
    expected: '2026-12-17',
  },
  {
    id: 'within-hours',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'Please book within 48 hours',
    expected: '2026-12-16',
  },
  {
    id: 'year-rollover',
    receivedAt: '2026-12-29T10:00:00Z',
    body: 'Reply by January 5',
    expected: '2027-01-05',
  },
  {
    id: 'earliest-wins',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'by December 30, or ideally by Wednesday',
    expected: '2026-12-16',
  },
  {
    id: 'none',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'Looking forward to speaking with you.',
    expected: null,
  },
  {
    id: 'invalid-date',
    receivedAt: '2026-12-14T10:00:00Z',
    body: 'by February 31',
    expected: null,
  },
];
