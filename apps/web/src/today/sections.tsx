import { Card, EmptyState, ErrorState } from '@autopilot/ui';
import Link from 'next/link';
import type { InsightCard } from './insight.js';
import type { TodaySection } from './view.js';

interface ListProps {
  readonly id: string;
  readonly heading: string;
  readonly section: TodaySection;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  /** Verb on each link, so the link text tells where it goes. */
  readonly action: string;
}

export function QueueSection(p: ListProps) {
  return (
    <section aria-labelledby={p.id}>
      <h2 id={p.id}>{p.heading}</h2>
      {p.section.entries.length === 0 ? (
        <EmptyState title={p.emptyTitle} description={p.emptyDescription} />
      ) : (
        <ul>
          {p.section.entries.map((e) => (
            <li key={e.id}>
              <Link className="ap-link-target" href={e.href}>
                {p.action}: {e.title}, {e.company}
              </Link>
              <p>{e.note}</p>
            </li>
          ))}
        </ul>
      )}
      {p.section.more > 0 ? (
        <p>
          and {p.section.more} more. <Link href="/applications">See all applications</Link>
        </p>
      ) : null}
    </section>
  );
}

export function QueueUnavailable({ id, heading }: { id: string; heading: string }) {
  return (
    <section aria-labelledby={id}>
      <h2 id={id}>{heading}</h2>
      <ErrorState
        title="Could not load this list"
        description="Something went wrong on our side. Try again in a moment."
      />
    </section>
  );
}

export function InsightSection({ card, failed }: { card: InsightCard | null; failed: boolean }) {
  return (
    <section aria-labelledby="insight-heading">
      <h2 id="insight-heading">This week&apos;s insight</h2>
      {failed ? (
        <ErrorState
          title="Could not load your insight"
          description="Something went wrong on our side. Try again in a moment."
        />
      ) : card === null ? (
        <EmptyState
          title="No insight yet"
          description="Insights appear once you have some applications with replies."
        />
      ) : card.status === 'too_small' ? (
        <Card>
          <p>
            Not enough applications to say anything reliable yet: {card.sampleSize} of the{' '}
            {card.needed} we need. We will not guess from less.
          </p>
        </Card>
      ) : (
        <Card>
          <h3>{card.headline}</h3>
          <p>{card.detail}</p>
          <p>
            <Link className="ap-link-target" href="/insights">
              See details and decide
            </Link>
          </p>
        </Card>
      )}
    </section>
  );
}
