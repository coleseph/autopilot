/** Words and times for the event screens (T-837 part 2): one place, so web and phone say the same things. */
import type { EventView } from '@autopilot/contracts';
import { remindersFor, whenText } from '@autopilot/core';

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
