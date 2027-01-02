/** Words and times for the event screens (T-837 part 2): one place, so web and phone say the same things. */
import type { EventSlotView, EventView } from '@autopilot/contracts';
import { remindersFor, whenText } from '@autopilot/core';
import type { SlotIntent } from './api.js';

export const EVENT_KIND_LABEL: Readonly<Record<EventView['kind'], string>> = {
  fair: 'Job fair',
  info_session: 'Info session',
  panel: 'Panel',
  coffee_chats: 'Coffee chats',
  meetup: 'Meetup',
};

export const EVENT_PLACE_LABEL: Readonly<Record<EventView['place'], string>> = {
  online: 'Online',
  in_person: 'In person',
  both: 'In person and online',
};

/** The start time in the person's own zone, and the event's zone too for an in-person event. */
export function eventWhen(e: EventView): ReturnType<typeof whenText> {
  return whenText(
    new Date(e.startsAt),
    e.viewerTimeZone ?? 'UTC',
    e.timeZone,
    e.place !== 'online',
  );
}

/** What the register screen says about reminders: which of the three are still ahead. */
export function reminderSentence(e: EventView, now: Date): string {
  const kinds = remindersFor(new Date(e.startsAt), now).map((r) => r.kind);
  if (kinds.length === 0) return 'The event starts soon, so there are no reminders to send.';
  const names = { week: 'a week before', day: 'a day before', hour: 'an hour before' } as const;
  return `We will remind you ${kinds.map((k) => names[k]).join(', ')}. An offer or a cancellation always shows in the app, even if you switch messages off.`;
}

/** One fixed sentence per closed failure reason of a registration. */
export const EVENT_REGISTER_TEXT: Readonly<Record<string, string>> = {
  limit_reached: 'This event is full or has just ended.',
  not_found: 'That event is not available to you.',
  signed_out: 'Please sign in again.',
};

/** What a slot means to this person, in words (T-837 part 3b). */
export const SLOT_STATUS_TEXT: Readonly<Record<EventSlotView['status'], string>> = {
  open: 'Free',
  mine: 'Booked by you',
  my_offer: 'A place was offered to you',
  waiting: 'You are waiting for this one',
  full: 'Taken',
};

/** The one button a slot shows for each status: what it does and the words on it. */
export const SLOT_ACTION: Readonly<
  Record<EventSlotView['status'], readonly { intent: SlotIntent; label: string }[]>
> = {
  open: [{ intent: 'book', label: 'Book this time' }],
  mine: [{ intent: 'unbook', label: 'Cancel this booking' }],
  my_offer: [
    { intent: 'take', label: 'Take this place' },
    { intent: 'leave', label: 'No thanks' },
  ],
  waiting: [{ intent: 'leave', label: 'Leave the waitlist' }],
  full: [{ intent: 'join', label: 'Join the waitlist' }],
};

/** One fixed sentence per outcome of a slot change; a refusal never says more than this. */
export const SLOT_RESULT_TEXT = {
  book: 'Booked.',
  unbook: 'Your booking is cancelled, and the place goes to the next person waiting.',
  join: 'You are on the waitlist. We will offer you the place if it frees up.',
  leave: 'Done.',
  take: 'Booked.',
  expired: 'That offer ran out, and the place went to the next person.',
  refused:
    'That did not work. The time may be taken, not open to you yet, or over your limit for now (3 bookings at first, then 6 with at most 2 per employer).',
} as const;

/** One slot time in the person's own zone. */
export function slotWhen(s: EventSlotView, e: EventView): string {
  return whenText(new Date(s.startsAt), e.viewerTimeZone ?? 'UTC', e.timeZone, false).local;
}
