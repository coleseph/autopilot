import { EVENT_KIND_LABEL, EVENT_PLACE_LABEL, eventWhen } from '@autopilot/app-client/events';
import type { EventView } from '@autopilot/contracts';
import { Badge, EmptyState, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getEventsSource } from '../../../events/source.js';

export const metadata: Metadata = { title: 'Events' };
export const dynamic = 'force-dynamic';

function Row({ e }: { readonly e: EventView }) {
  const when = eventWhen(e);
  return (
    <li data-testid="event-row">
      <h2>
        <Link className="ap-link-target" href={`/events/${e.id}`}>
          {e.title}
        </Link>{' '}
        <Badge tone="neutral">{EVENT_KIND_LABEL[e.kind]}</Badge>{' '}
        {e.registration?.state === 'registered' ? <Badge tone="success">Registered</Badge> : null}
      </h2>
      <p>
        <time dateTime={e.startsAt}>{when.local}</time> · {EVENT_PLACE_LABEL[e.place]}
      </p>
    </li>
  );
}

export default async function EventsPage() {
  const res = await getEventsSource().list();
  if (!res.ok)
    return (
      <>
        <PageHeader title="Events" />
        <ErrorState
          title="Events are not available right now"
          description="We could not load them. Nothing was changed."
        />
      </>
    );
  return (
    <>
      <PageHeader
        title="Events"
        description="Job fairs, info sessions, panels and coffee chats. Registering shares nothing with the host. Times are in your own time zone."
      />
      {res.value.length === 0 ? (
        <EmptyState
          title="No events coming up"
          description="When an event opens, it shows up here."
        />
      ) : (
        <ul aria-label="Upcoming events">
          {res.value.map((e) => (
            <Row key={e.id} e={e} />
          ))}
        </ul>
      )}
    </>
  );
}
