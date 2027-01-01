import type { InterviewItem } from '@autopilot/contracts';
import { nextStepOf, reminderFor, stageOf, type InterviewStage } from '@autopilot/core';
import {
  FORMAT_LABEL,
  factsOf,
  reminderText,
  stageFactsOf,
  whenInZone,
} from '../../../../lib/interviews-view.js';
import { ActionForm, Badge, ErrorState, Input, PageHeader, Section } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { InterviewsUnavailableError, getInterviewSource } from '../../../../interviews/source.js';
import { PipelineUnavailableError, getPipelineSource } from '../../../../pipeline/source.js';
import { tabOf } from '../../../../lib/prep-view.js';
import { interviewAction } from '../actions.js';
import { Action } from '../parts.js';
import { KindSection } from './kind-section.js';
import { PrepBody } from './prep-body.js';

export const metadata: Metadata = { title: 'Interview' };
export const dynamic = 'force-dynamic';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Props {
  readonly params: Promise<{ itemId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/** T-847 AC 1: an interview the matcher was not sure about asks which application it is. */
async function WhichApplication({ itemId }: { itemId: string }) {
  let apps;
  try {
    apps = await getPipelineSource().list();
  } catch (e) {
    if (!(e instanceof PipelineUnavailableError)) throw e;
    return <p role="status">We could not load your applications. Nothing was changed.</p>;
  }
  return (
    <Section id="which-application" title="Which application is this?">
      {apps.length === 0 ? (
        <p>You have no applications yet. Once you apply somewhere, you can link this interview.</p>
      ) : (
        <ActionForm
          action={interviewAction}
          submitLabel="Link and start my prep pack"
          pendingText="Linking…"
        >
          <input type="hidden" name="itemId" value={itemId} />
          <input type="hidden" name="action" value="link" />
          <label htmlFor="applicationId">Application</label>
          <select className="ap-select" id="applicationId" name="applicationId" required>
            {apps.map((a) => (
              <option key={a.id} value={a.id}>
                {a.company}: {a.title}
              </option>
            ))}
          </select>
        </ActionForm>
      )}
    </Section>
  );
}

function Details({ i }: { i: InterviewItem }) {
  const inv = i.invitation ?? null;
  return (
    <dl>
      {i.scheduledAt === null ? null : (
        <>
          <dt>When (your time zone)</dt>
          <dd>
            <time dateTime={i.scheduledAt}>{whenInZone(i.scheduledAt, i.timeZone)}</time>
          </dd>
        </>
      )}
      {inv?.format == null ? null : (
        <>
          <dt>Kind</dt>
          <dd>{FORMAT_LABEL[inv.format]}</dd>
        </>
      )}
      {inv?.location == null || inv.location.startsWith('http') ? null : (
        <>
          <dt>Place</dt>
          <dd>{inv.location}</dd>
        </>
      )}
      {inv?.meetingUrl == null ? null : (
        <>
          <dt>Meeting link</dt>
          <dd>
            <a
              className="ap-link-target"
              href={inv.meetingUrl}
              rel="noopener noreferrer"
              target="_blank"
            >
              Join the call (opens in a new tab)
            </a>
          </dd>
        </>
      )}
      {inv === null || inv.interviewers.length === 0 ? null : (
        <>
          <dt>Interviewers</dt>
          <dd>{inv.interviewers.join(', ')}</dd>
        </>
      )}
    </dl>
  );
}

function Controls({
  item,
  stage,
  cancelled,
}: {
  item: InterviewItem;
  stage: InterviewStage;
  cancelled: boolean;
}) {
  return (
    <>
      {item.schedulingUrl === null || !item.senderVerified || cancelled ? null : (
        <p>
          <a
            className="ap-link-target"
            href={item.schedulingUrl}
            rel="noopener noreferrer"
            target="_blank"
          >
            Pick a time with {item.provider ?? 'the scheduler'} (opens in a new tab)
          </a>
        </p>
      )}
      {stage === 'to_schedule' ? (
        <ActionForm
          action={interviewAction}
          submitLabel="Save the time"
          variant="secondary"
          pendingText="Saving…"
        >
          <input type="hidden" name="itemId" value={item.id} />
          <input type="hidden" name="action" value="schedule" />
          <input type="hidden" name="offset" value="0" />
          <label htmlFor="when">Interview time (UTC)</label>
          <Input id="when" name="when" type="datetime-local" required />
        </ActionForm>
      ) : null}
      {stage === 'needs_thank_you' ? (
        <Action id={item.id} action="thank_you" label="I sent my thank-you note" />
      ) : null}
      <p>
        <Link className="ap-link-target" href="/interviews/practice">
          Practice interview questions
        </Link>
      </p>
      <Action id={item.id} action="dismiss" label="Remove from queue" />
    </>
  );
}

export default async function InterviewPage({ params, searchParams }: Props) {
  const { itemId } = await params;
  const q = await searchParams;
  if (!ID.test(itemId)) notFound();
  let item: InterviewItem | undefined;
  try {
    item = (await getInterviewSource().list()).find((i) => i.id === itemId);
  } catch (e) {
    if (!(e instanceof InterviewsUnavailableError)) throw e;
    return (
      <>
        <PageHeader title="Interview" back={{ href: '/interviews', label: 'Back to interviews' }} />
        <ErrorState
          title="This interview is not available right now"
          description="We could not load it. Nothing was changed."
        />
      </>
    );
  }
  if (item === undefined) notFound();
  const now = new Date();
  const stage = stageOf(stageFactsOf(item, now));
  const step = nextStepOf(stage);
  const reminder = reminderFor(factsOf(item, now), now);
  const cancelled = item.cancelledAt != null;
  return (
    <>
      <PageHeader title="Interview" back={{ href: '/interviews', label: 'Back to interviews' }} />
      {cancelled ? (
        <p role="status">
          <Badge tone="attention">Cancelled</Badge> The employer cancelled this event. Nothing is
          lost: if they send a new time, this interview moves to it.
        </p>
      ) : null}
      <p>
        <strong>Next step:</strong> {step.label}
        {reminder === null || cancelled ? null : (
          <>
            {' '}
            <Badge tone="attention">{reminderText(reminder)}</Badge>
          </>
        )}
      </p>
      <Details i={item} />
      {stage === 'unlinked' ? <WhichApplication itemId={item.id} /> : null}
      {item.applicationId === null ? null : (
        <p>
          <Link className="ap-link-target" href={`/applications/${item.applicationId}`}>
            Open the application
          </Link>
        </p>
      )}
      <Controls item={item} stage={stage} cancelled={cancelled} />
      {cancelled ? null : <KindSection item={item} now={now} />}
      {item.applicationId === null ? null : (
        <PrepBody itemId={item.id} tab={tabOf(typeof q.tab === 'string' ? q.tab : undefined)} />
      )}
    </>
  );
}
