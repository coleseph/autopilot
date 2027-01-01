import {
  EVENT_KIND_LABEL,
  EVENT_PLACE_LABEL,
  eventWhen,
  reminderSentence,
  SLOT_ACTION,
  SLOT_STATUS_TEXT,
  slotWhen,
} from '@autopilot/app-client/events';
import type { EventSlotView, EventView } from '@autopilot/contracts';
import { ActionForm, Badge, ErrorState, PageHeader } from '@autopilot/ui';
import type { Metadata } from 'next';
import { getEventsSource } from '../../../../events/source.js';
import { cancelAction, registerAction, slotAction } from '../actions.js';

export const metadata: Metadata = { title: 'Event' };
export const dynamic = 'force-dynamic';

export default async function EventPage({
  params,
}: {
  readonly params: Promise<{ eventId: string }>;
}) {
  const { eventId } = await params;
  const res = await getEventsSource().get(eventId);
  const back = { href: '/events', label: 'Back to events' };
  if (!res.ok)
    return (
      <>
        <PageHeader title="Event" back={back} />
        <ErrorState
          title="That event is not available"
          description="It may have been cancelled, or it is not open to you."
        />
      </>
    );
  return <Detail e={res.value} back={back} />;
}

async function Detail({
  e,
  back,
}: {
  readonly e: EventView;
  readonly back: { readonly href: string; readonly label: string };
}) {
  const when = eventWhen(e);
  const registered = e.registration?.state === 'registered';
  const google = registered ? await getEventsSource().calendar(e.id) : null;
  return (
    <>
      <PageHeader title={e.title} back={back} />
      <p>
        <Badge tone="neutral">{EVENT_KIND_LABEL[e.kind]}</Badge>{' '}
        <Badge tone="neutral">{EVENT_PLACE_LABEL[e.place]}</Badge>
      </p>
      <dl>
        <dt>When (your time zone)</dt>
        <dd>
          <time dateTime={e.startsAt}>{when.local}</time>
        </dd>
        {when.eventZone === null ? null : (
          <>
            <dt>When (at the event)</dt>
            <dd>{when.eventZone}</dd>
          </>
        )}
        {e.address === null ? null : (
          <>
            <dt>Where</dt>
            <dd>{e.address}</dd>
          </>
        )}
      </dl>
      {e.text === '' ? null : <p>{e.text}</p>}
      {e.ended ? (
        <p role="status">This event has ended.</p>
      ) : registered ? (
        <>
          <Registered e={e} googleUrl={google?.ok === true ? google.value.googleUrl : null} />
          <Slots e={e} />
        </>
      ) : (
        <section aria-labelledby="reg-h">
          <h2 id="reg-h">Register</h2>
          <p>Registering takes your account and nothing else. It shares nothing with the host.</p>
          <ActionForm action={registerAction} submitLabel="Register">
            <input type="hidden" name="eventId" value={e.id} />
          </ActionForm>
        </section>
      )}
    </>
  );
}

function Registered({
  e,
  googleUrl,
}: {
  readonly e: EventView;
  readonly googleUrl: string | null;
}) {
  return (
    <section aria-labelledby="reg-h">
      <h2 id="reg-h">You are registered</h2>
      <p>{reminderSentence(e, new Date())}</p>
      <p>
        <a href={`/events/${e.id}/calendar.ics`}>Add to your calendar (.ics file)</a>
        {googleUrl !== null ? (
          <>
            {' · '}
            <a href={googleUrl} rel="noreferrer">
              Add to Google Calendar
            </a>
          </>
        ) : null}
      </p>
      <ActionForm action={cancelAction} submitLabel="Cancel my registration" variant="secondary">
        <input type="hidden" name="eventId" value={e.id} />
      </ActionForm>
    </section>
  );
}

/** The times to book at a fair or a coffee-chat event: only for someone registered. */
async function Slots({ e }: { readonly e: EventView }) {
  if (e.kind !== 'fair' && e.kind !== 'coffee_chats') return null;
  const res = await getEventsSource().slots(e.id);
  if (!res.ok || res.value.length === 0) return null;
  return (
    <section aria-labelledby="slots-h">
      <h2 id="slots-h">Book a time</h2>
      <p>
        You can hold 3 bookings at first, then 6 (at most 2 with one employer) once the next round
        opens. The employer sees who booked only when the time comes.
      </p>
      <ul>
        {res.value.map((s) => (
          <SlotRow key={s.slotId} s={s} e={e} />
        ))}
      </ul>
    </section>
  );
}

function SlotRow({ s, e }: { readonly s: EventSlotView; readonly e: EventView }) {
  const ref = s.bookingId ?? s.entryId ?? s.slotId;
  return (
    <li>
      <strong>{s.employer}</strong> · <time dateTime={s.startsAt}>{slotWhen(s, e)}</time> ·{' '}
      {SLOT_STATUS_TEXT[s.status]}
      {SLOT_ACTION[s.status].map((a) => (
        <ActionForm
          key={a.intent}
          action={slotAction}
          submitLabel={a.label}
          variant={a.intent === 'book' || a.intent === 'take' ? 'primary' : 'secondary'}
        >
          <input type="hidden" name="eventId" value={e.id} />
          <input type="hidden" name="intent" value={a.intent} />
          <input type="hidden" name="ref" value={a.intent === 'join' ? s.slotId : ref} />
        </ActionForm>
      ))}
    </li>
  );
}
