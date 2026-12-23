import type { NeedsYouItem } from '@autopilot/contracts';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Select,
  StatGroup,
  StatTile,
  Textarea,
  VisuallyHidden,
} from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { loadInsights } from '../../lib/insights-api.js';
import { topCard } from '../../lib/insights-view.js';
import { NAV_SECTIONS } from '../../lib/nav.js';
import { loadNeedsYou } from '../../lib/needs-you-api.js';
import {
  itemHeading,
  OUTCOME_TEXT,
  reasonText,
  RESOLVE_FAILURE_TEXT,
} from '../../lib/needs-you-view.js';
import {
  InsightUnavailableError,
  getRegisteredInsightSource,
  type InsightCard,
} from '../../today/insight.js';
import { PipelineUnavailableError, getPipelineSource } from '../../pipeline/source.js';
import { InsightSection, QueueSection, QueueUnavailable } from '../../today/sections.js';
import { buildToday, type TodayView } from '../../today/view.js';
import { resolveNeedsYouAction } from './actions.js';
import { serverDeps } from '../../lib/server-api.js';

export const metadata: Metadata = { title: 'Today' };
export const dynamic = 'force-dynamic';
const today = NAV_SECTIONS[0];

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) {
    const text = Object.hasOwn(RESOLVE_FAILURE_TEXT, error)
      ? RESOLVE_FAILURE_TEXT[error as keyof typeof RESOLVE_FAILURE_TEXT]
      : RESOLVE_FAILURE_TEXT.unavailable;
    return <p role="alert">{text}</p>;
  }
  if (notice !== undefined && Object.hasOwn(OUTCOME_TEXT, notice))
    return <p role="status">{OUTCOME_TEXT[notice as keyof typeof OUTCOME_TEXT]}</p>;
  return null;
}

function AnswerField({ item }: { item: NeedsYouItem }) {
  const id = `answer-${item.id}`;
  if (item.options.length > 0) {
    return (
      <label htmlFor={id}>
        Your answer{' '}
        <Select id={id} name="text" required defaultValue="">
          <option value="" disabled>
            Choose one
          </option>
          {item.options.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  return (
    <>
      <label htmlFor={id}>Your answer</label>
      <Textarea
        id={id}
        name="text"
        rows={4}
        maxLength={4000}
        required
        defaultValue={item.suggestion?.text ?? ''}
      />
    </>
  );
}

function Suggestion({ item }: { item: NeedsYouItem }) {
  if (item.suggestion === null) return null;
  return (
    <details>
      <summary>Suggested answer, from your experience</summary>
      <p>{item.suggestion.text}</p>
      {item.suggestion.facts.length > 0 ? (
        <>
          <p>Based on:</p>
          <ul>
            {item.suggestion.facts.map((f) => (
              <li key={f.id}>{f.text}</li>
            ))}
          </ul>
        </>
      ) : null}
    </details>
  );
}

function FieldItem({ item }: { item: NeedsYouItem }) {
  return (
    <form action={resolveNeedsYouAction}>
      <input type="hidden" name="itemId" value={item.id} />
      <p>
        <strong>{item.questionText ?? 'A question on the form'}</strong>
      </p>
      <Suggestion item={item} />
      <AnswerField item={item} />
      <fieldset>
        <legend>Use this answer</legend>
        {item.canSave ? (
          <label>
            <input type="radio" name="save" value="save" defaultChecked /> Save to my answers for
            future applications
          </label>
        ) : null}
        <label>
          <input type="radio" name="save" value="once" defaultChecked={!item.canSave} /> For this
          application only
        </label>
      </fieldset>
      <Button type="submit" name="action" value="answer">
        Use this answer
      </Button>
    </form>
  );
}

/** Self-ID (S3) questions are never typed here: they are set, encrypted, on the self-ID screen. */
function SensitiveItem({ item }: { item: NeedsYouItem }) {
  return (
    <form action={resolveNeedsYouAction}>
      <input type="hidden" name="itemId" value={item.id} />
      <p>
        <strong>{item.questionText ?? 'A voluntary self-identification question'}</strong>
      </p>
      <p>
        This is a voluntary self-identification question. Set your answer, or choose not to say, on
        the <Link href="/answers">self-ID screen</Link>, where it is stored encrypted. Then come
        back and mark this done.
      </p>
      <Button type="submit" name="action" value="done">
        I have set it
      </Button>
    </form>
  );
}

function Item({ item }: { item: NeedsYouItem }) {
  const headingId = `item-${item.id}`;
  return (
    <li>
      <Card aria-labelledby={headingId} role="group">
        <h3 id={headingId}>{itemHeading(item)}</h3>
        <Badge tone="attention">Needs you</Badge> <span>{reasonText(item.reason)}</span>
        {item.sensitive ? (
          <SensitiveItem item={item} />
        ) : item.kind === 'field' ? (
          <FieldItem item={item} />
        ) : (
          <form action={resolveNeedsYouAction}>
            <input type="hidden" name="itemId" value={item.id} />
            <Button type="submit" name="action" value="done">
              I have done it
            </Button>
          </form>
        )}
        <form action={resolveNeedsYouAction}>
          <input type="hidden" name="itemId" value={item.id} />
          <Button type="submit" name="action" value="withdraw" variant="secondary">
            Withdraw this application
          </Button>
        </form>
      </Card>
    </li>
  );
}

/** Each section loads on its own, so the three reads run side by side and the shell paints first. */
async function NeedsYouSection() {
  const res = await loadNeedsYou(await serverDeps());
  const empty = (
    <EmptyState
      title={today?.emptyTitle ?? 'Nothing needs you right now'}
      description={today?.emptyDescription ?? ''}
    />
  );
  return (
    <section aria-labelledby="needs-you-heading">
      <h2 id="needs-you-heading">
        <VisuallyHidden>Needs you</VisuallyHidden>
      </h2>
      {!res.ok ? (
        <ErrorState
          title="Could not load what needs you"
          description={RESOLVE_FAILURE_TEXT[res.reason]}
        />
      ) : res.value.length === 0 ? (
        empty
      ) : (
        <ul>
          {res.value.map((item) => (
            <Item key={item.id} item={item} />
          ))}
        </ul>
      )}
    </section>
  );
}

async function QueueSections() {
  let view: TodayView | null = null;
  try {
    view = buildToday(await getPipelineSource().list(), new Date());
  } catch (e) {
    if (!(e instanceof PipelineUnavailableError)) throw e;
  }
  if (view === null) {
    return (
      <>
        <QueueUnavailable id="one-tap-heading" heading="Ready to review" />
        <QueueUnavailable id="interviews-heading" heading="Interviews to schedule" />
        <QueueUnavailable id="follow-ups-heading" heading="Follow-ups due" />
      </>
    );
  }
  const count = (s: TodayView['oneTap']): string => String(s.entries.length + s.more);
  return (
    <>
      <StatGroup>
        <StatTile label="Ready to review" value={count(view.oneTap)} href="#one-tap-heading" />
        <StatTile
          label="Interviews to schedule"
          value={count(view.interviews)}
          href="#interviews-heading"
        />
        <StatTile label="Follow-ups due" value={count(view.followUps)} href="#follow-ups-heading" />
      </StatGroup>
      <QueueSection
        id="one-tap-heading"
        heading="Ready to review"
        section={view.oneTap}
        action="Review"
        emptyTitle="Nothing to review"
        emptyDescription="One-tap applications that are ready for your approval appear here."
      />
      <QueueSection
        id="interviews-heading"
        heading="Interviews to schedule"
        section={view.interviews}
        action="Open"
        emptyTitle="No interviews waiting"
        emptyDescription="When a company asks to interview you, it appears here."
      />
      <QueueSection
        id="follow-ups-heading"
        heading="Follow-ups due"
        section={view.followUps}
        action="Open"
        emptyTitle="No follow-ups due"
        emptyDescription="Applications with no reply after a week appear here."
      />
    </>
  );
}

async function InsightSlot() {
  let card: InsightCard | null = null;
  let insightFailed = false;
  try {
    const registered = getRegisteredInsightSource();
    if (registered !== undefined) {
      card = await registered.top();
    } else {
      const res = await loadInsights(await serverDeps());
      if (res.ok) card = topCard(res.value);
      else insightFailed = true;
    }
  } catch (e) {
    if (!(e instanceof InsightUnavailableError)) throw e;
    insightFailed = true;
  }
  return <InsightSection card={card} failed={insightFailed} />;
}

export default async function TodayPage({ searchParams }: Props) {
  const q = await searchParams;
  return (
    <>
      <PageHeader
        title="Today"
        description="What needs you, what is ready, and what is waiting."
        actions={
          <a className="ap-button" href="/applications">
            All applications
          </a>
        }
      />
      <Banner error={one(q.error)} notice={one(q.notice)} />
      <Suspense fallback={<LoadingState label="Loading what needs you" />}>
        <NeedsYouSection />
      </Suspense>
      <Suspense fallback={<LoadingState label="Loading your queues" />}>
        <QueueSections />
      </Suspense>
      <Suspense fallback={<LoadingState label="Loading this week's insight" />}>
        <InsightSlot />
      </Suspense>
    </>
  );
}
