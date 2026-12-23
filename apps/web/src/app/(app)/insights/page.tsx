import type { InsightView } from '@autopilot/contracts';
import { Badge, Button, Card, EmptyState, ErrorState } from '@autopilot/ui';
import type { Metadata } from 'next';
import { loadInsights } from '../../../lib/insights-api.js';
import {
  INSIGHT_FAILURE_TEXT,
  INSIGHT_NOTICES,
  actionSentence,
  confidenceLine,
  evidenceLine,
  headline,
  isInsightNotice,
  isOpen,
  progressLine,
} from '../../../lib/insights-view.js';
import { serverDeps } from '../../../lib/server-api.js';
import type { FailureReason } from '../../../lib/support-api.js';
import { acceptAction, dismissAction } from './actions.js';

export const metadata: Metadata = { title: 'Insights' };
export const dynamic = 'force-dynamic';

interface Props {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const one = (v: string | string[] | undefined): string | undefined =>
  typeof v === 'string' ? v : undefined;

function Banner({ error, notice }: { error: string | undefined; notice: string | undefined }) {
  if (error !== undefined) {
    const text = Object.hasOwn(INSIGHT_FAILURE_TEXT, error)
      ? INSIGHT_FAILURE_TEXT[error as FailureReason]
      : INSIGHT_FAILURE_TEXT.unavailable;
    return <p role="alert">{text}</p>;
  }
  return isInsightNotice(notice) ? <p role="status">{INSIGHT_NOTICES[notice]}</p> : null;
}

function Item({ item }: { item: InsightView }) {
  return (
    <Card>
      <h3>{headline(item)}</h3>
      {item.status === 'applied' ? <Badge tone="info">Taken</Badge> : null}
      {item.status === 'dismissed' ? <Badge tone="info">Dismissed</Badge> : null}
      <ul>
        <li>{evidenceLine(item.better)}</li>
        <li>{evidenceLine(item.worse)}</li>
      </ul>
      <p>{confidenceLine(item)}</p>
      <p>{actionSentence(item)}</p>
      {isOpen(item) ? (
        <div>
          <form action={acceptAction}>
            <input type="hidden" name="insightId" value={item.id} />
            <Button type="submit">I will do this</Button>
          </form>
          <form action={dismissAction}>
            <input type="hidden" name="insightId" value={item.id} />
            <Button type="submit" variant="secondary">
              Dismiss
            </Button>
          </form>
        </div>
      ) : null}
    </Card>
  );
}

export default async function InsightsPage({ searchParams }: Props) {
  const q = await searchParams;
  const res = await loadInsights(await serverDeps());
  return (
    <>
      <h1>Insights</h1>
      <p>
        What your own applications suggest. We only show a suggestion when each group it compares
        has enough applications behind it, and we never change a setting for you.
      </p>
      <Banner error={one(q.error)} notice={one(q.notice)} />
      {res.ok ? (
        res.value.items.length === 0 ? (
          <EmptyState title="Nothing to suggest yet" description={progressLine(res.value)} />
        ) : (
          <section aria-labelledby="suggestions-heading">
            <h2 id="suggestions-heading">Suggestions</h2>
            {res.value.items.map((i) => (
              <Item key={i.id} item={i} />
            ))}
          </section>
        )
      ) : (
        <ErrorState
          title="Could not load your insights"
          description={INSIGHT_FAILURE_TEXT[res.reason]}
        />
      )}
    </>
  );
}
