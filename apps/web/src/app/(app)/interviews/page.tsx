import { bucketOf, reminderFor, type QueueBucket, type Reminder } from '@autopilot/core';
import { Badge, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  InterviewsUnavailableError,
  getInterviewSource,
  type InterviewItem,
} from '../../../interviews/source.js';

export const metadata: Metadata = { title: 'Interviews' };
export const dynamic = 'force-dynamic';

const BUCKETS: readonly { id: QueueBucket; label: string; empty: string }[] = [
  {
    id: 'ready_to_schedule',
    label: 'Ready to schedule',
    empty: 'Nothing is waiting on you to pick a time.',
  },
  { id: 'upcoming', label: 'Upcoming', empty: 'No interviews are scheduled.' },
  { id: 'follow_up', label: 'Follow-ups', empty: 'No thank-you notes are due.' },
];

function reminderText(r: Reminder): string {
  switch (r.kind) {
    case 'reply_overdue':
      return `Reply overdue by ${String(r.days)} day${r.days === 1 ? '' : 's'}`;
    case 'reply_soon':
      return `Reply due in ${String(r.hours)} hours`;
    case 'interview_soon':
      return `Interview in ${String(r.hours)} hours`;
    case 'send_thank_you':
      return 'Send a thank-you note';
  }
}

function Item({ i, now }: { i: InterviewItem; now: Date }) {
  const reminder = reminderFor(i, now);
  return (
    <li>
      <Link href={`/applications/${i.applicationId}`}>
        {i.title}, {i.company}
      </Link>
      {reminder === null ? null : (
        <p>
          <Badge tone="attention">{reminderText(reminder)}</Badge>
        </p>
      )}
      {i.scheduledAt === null ? null : (
        <p>
          Scheduled for{' '}
          <time dateTime={i.scheduledAt}>{i.scheduledAt.slice(0, 16).replace('T', ' ')} UTC</time>
        </p>
      )}
      {i.replyBy === null || i.scheduledAt !== null ? null : <p>Reply by {i.replyBy}.</p>}
      {i.schedulingUrl === null ? (
        i.scheduledAt === null ? (
          <p>No scheduling link found. Open the email and reply with your availability.</p>
        ) : null
      ) : i.senderVerified ? (
        <p>
          <a href={i.schedulingUrl} rel="noopener noreferrer" target="_blank">
            Pick a time with {i.provider ?? 'the scheduler'} (opens in a new tab)
          </a>
        </p>
      ) : (
        <p>
          A scheduling link was found, but the sender could not be verified. Check the email before
          you use it. We do not link it here.
        </p>
      )}
    </li>
  );
}

export default async function InterviewsPage() {
  let items: InterviewItem[];
  try {
    items = await getInterviewSource().list();
  } catch (e) {
    if (!(e instanceof InterviewsUnavailableError)) throw e;
    return (
      <>
        <h1>Interviews</h1>
        <ErrorState
          title="Interviews are not available yet"
          description="This screen is not connected to your inbox yet. Nothing was changed."
        />
      </>
    );
  }
  if (items.length === 0) {
    return (
      <>
        <h1>Interviews</h1>
        <EmptyState
          title="No interviews yet"
          description="When an employer asks to talk, scheduling and prep show up here, along with the Coach."
        />
      </>
    );
  }
  const now = new Date();
  return (
    <>
      <h1>Interviews</h1>
      <p>Your interview action queue.</p>
      {BUCKETS.map((b) => {
        const rows = items.filter((i) => bucketOf(i) === b.id);
        return (
          <section key={b.id} aria-labelledby={`b-${b.id}`}>
            <h2 id={`b-${b.id}`}>
              {b.label} ({rows.length})
            </h2>
            {rows.length === 0 ? (
              <p>{b.empty}</p>
            ) : (
              <ul>
                {rows.map((i) => (
                  <Item key={i.id} i={i} now={now} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}
