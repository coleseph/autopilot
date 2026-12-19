import type { InterviewItem } from '@autopilot/contracts';
import { bucketOf, reminderFor, type QueueBucket } from '@autopilot/core';
import { Badge, Button, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { ERROR, NOTICE, factsOf, reminderText } from '../../../lib/interviews-view.js';
import { InterviewsUnavailableError, getInterviewSource } from '../../../interviews/source.js';
import { interviewAction } from './actions.js';

export const metadata: Metadata = { title: 'Interviews' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

const BUCKETS: readonly { id: QueueBucket; label: string; empty: string }[] = [
  {
    id: 'ready_to_schedule',
    label: 'Ready to schedule',
    empty: 'Nothing is waiting on you to pick a time.',
  },
  { id: 'upcoming', label: 'Upcoming', empty: 'No interviews are scheduled.' },
  { id: 'follow_up', label: 'Follow-ups', empty: 'No thank-you notes are due.' },
];

function Banner({ q }: { q: Props['searchParams'] extends Promise<infer T> ? T : never }) {
  const error = one(q.error);
  const notice = one(q.notice);
  if (error !== undefined)
    return <p role="alert">{Object.hasOwn(ERROR, error) ? ERROR[error] : ERROR.unavailable}</p>;
  if (notice !== undefined && Object.hasOwn(NOTICE, notice))
    return <p role="status">{NOTICE[notice]}</p>;
  return null;
}

function Action({ id, action, label }: { id: string; action: string; label: string }) {
  return (
    <form action={interviewAction}>
      <input type="hidden" name="itemId" value={id} />
      <input type="hidden" name="action" value={action} />
      <Button type="submit" variant="secondary">
        {label}
      </Button>
    </form>
  );
}

/** The item's heading line, with the prep link when it is tied to an application (T-601). */
function ItemTitle({ i }: { i: InterviewItem }) {
  return i.applicationId === null ? (
    <>
      <p>Interview request</p>
      <p>Link to an application to get a prep pack.</p>
    </>
  ) : (
    <>
      <Link className="ap-link-target" href={`/applications/${i.applicationId}`}>
        Interview request: open the application
      </Link>{' '}
      <Link className="ap-link-target" href={`/interviews/${i.id}/prep`}>
        Prep for this interview
      </Link>
    </>
  );
}

function Item({ i, now, bucket }: { i: InterviewItem; now: Date; bucket: QueueBucket }) {
  const facts = factsOf(i, now);
  const reminder = reminderFor(facts, now);
  const pick = `when-${i.id}`;
  return (
    <li>
      <ItemTitle i={i} />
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
      {facts.replyBy === null || i.scheduledAt !== null ? null : <p>Reply by {facts.replyBy}.</p>}
      {i.schedulingUrl === null ? (
        i.scheduledAt === null ? (
          <p>
            {i.senderVerified
              ? 'No scheduling link found. Open the email and reply with your availability.'
              : 'We could not verify the sender, so no link is shown. Open the email and check it before you reply.'}
          </p>
        ) : null
      ) : (
        <p>
          <a
            className="ap-link-target"
            href={i.schedulingUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            Pick a time with {i.provider ?? 'the scheduler'} (opens in a new tab)
          </a>
        </p>
      )}
      {bucket === 'ready_to_schedule' ? (
        <form action={interviewAction}>
          <input type="hidden" name="itemId" value={i.id} />
          <input type="hidden" name="action" value="schedule" />
          <input type="hidden" name="offset" value="0" />
          <label htmlFor={pick}>Interview time (UTC)</label>
          <input className="ap-input" id={pick} name="when" type="datetime-local" required />
          <Button type="submit" variant="secondary">
            Save the time
          </Button>
        </form>
      ) : null}
      {bucket === 'follow_up' ? (
        <Action id={i.id} action="thank_you" label="I sent my thank-you note" />
      ) : null}
      <Action id={i.id} action="dismiss" label="Remove from queue" />
    </li>
  );
}

export default async function InterviewsPage({ searchParams }: Props) {
  const q = await searchParams;
  let items: readonly InterviewItem[];
  try {
    items = await getInterviewSource().list();
  } catch (e) {
    if (!(e instanceof InterviewsUnavailableError)) throw e;
    return (
      <>
        <h1>Interviews</h1>
        <ErrorState
          title="Interviews are not available right now"
          description="We could not load your interview queue. Nothing was changed."
        />
      </>
    );
  }
  if (items.length === 0) {
    return (
      <>
        <h1>Interviews</h1>
        <Banner q={q} />
        <p>
          <Link className="ap-link-target" href="/interviews/practice">
            Practice interview questions
          </Link>
        </p>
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
      <p>
        <Link className="ap-link-target" href="/interviews/practice">
          Practice interview questions
        </Link>
      </p>
      <Banner q={q} />
      {BUCKETS.map((b) => {
        const rows = items.filter((i) => bucketOf(factsOf(i, now)) === b.id);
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
                  <Item key={i.id} i={i} now={now} bucket={b.id} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </>
  );
}
