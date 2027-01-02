/**
 * What the landing page chat shows for one answer (T-867), shared by the website and, later, the phone
 * (T-873). Every sentence of the reply is already worded by the API from the templates of T-864; this
 * file only lays them out and words the parts that are not sentences of the chat (a job card, a button).
 */
import { MAX_SAMPLE_JOBS, type StartAnswer, type StartJob } from '@autopilot/contracts';
import { showCount } from '@autopilot/core';

export const START_COPY = {
  heading: 'What jobs are you looking for?',
  hint: 'Tell me the work, the place and the pay if you like.',
  examples: ['Backend engineer, remote, $150k', 'Nurse near Phoenix', 'Electrician in Dallas'],
  send: 'Send',
  skip: 'Skip',
  clear: 'Clear everything',
  formInstead: 'Use a form instead',
  panelHeading: 'What I know so far',
  panelEmpty: 'Nothing yet. Nothing is saved until you send something.',
  remove: 'Remove',
  save: 'Save this and start applying',
  saveHint: 'Make an account to keep this and start applying.',
  jobsHeading: 'Jobs that fit',
  unavailable: "I can't count right now. Try again in a minute.",
  busy: 'That took too long, or two things happened at once. Try again.',
  payBase: 'Base pay only',
  payTotal: 'Base pay and commission',
} as const;

/** "$120,000 to $150,000 a year", "$45 an hour", or "Pay not given". */
export function payText(pay: StartJob['pay']): string {
  if (pay === null || (pay.min === null && pay.max === null)) return 'Pay not given';
  const unit = pay.period === 'hour' ? 'an hour' : 'a year';
  const money = (n: number) => `$${n.toLocaleString('en-US')}`;
  if (pay.min !== null && pay.max !== null && pay.min !== pay.max) {
    return `${money(pay.min)} to ${money(pay.max)} ${unit}`;
  }
  return `${money(pay.max ?? pay.min ?? 0)} ${unit}`;
}

/** "Posted today", "Posted 3 days ago"; nothing when the date is not known. */
export function postedText(postedAt: string | null, now: Date): string | null {
  if (postedAt === null) return null;
  const days = Math.floor((now.getTime() - new Date(postedAt).getTime()) / 86_400_000);
  if (!Number.isFinite(days) || days < 0) return null;
  if (days === 0) return 'Posted today';
  return days === 1 ? 'Posted 1 day ago' : `Posted ${String(days)} days ago`;
}

export interface JobCard {
  readonly id: string;
  readonly title: string;
  readonly company: string;
  readonly place: string;
  readonly pay: string;
  readonly posted: string | null;
}

export function jobCard(job: StartJob, now: Date): JobCard {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    place: job.place ?? 'Place not given',
    pay: payText(job.pay),
    posted: postedText(job.postedAt, now),
  };
}

export interface StartView {
  /** The number of jobs that fit, worded ("412", "10,000+"), or null when nothing was counted. */
  readonly fits: string | null;
  /** The same number for the next request's `shown`, or null. */
  readonly shownFits: number | null;
  readonly cards: readonly JobCard[];
  /** The count failed: the page says so (a limit has its own sentence in `lines`). */
  readonly notice: 'unavailable' | null;
  readonly canSave: boolean;
}

export function startView(answer: StartAnswer, now: Date): StartView {
  const jobs = answer.jobs.is === 'ok' ? answer.jobs.jobs.slice(0, MAX_SAMPLE_JOBS) : [];
  return {
    fits: answer.count.is === 'ok' ? showCount(answer.count.fits) : null,
    shownFits: answer.count.is === 'ok' ? answer.count.fits : null,
    cards: jobs.map((j) => jobCard(j, now)),
    notice:
      answer.count.is === 'refused' && answer.count.by === 'unavailable' ? 'unavailable' : null,
    canSave: answer.count.is === 'ok',
  };
}
