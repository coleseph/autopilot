/**
 * When an event reminder goes out (docs/design/T-835.md 4.1): a week, a day and an hour before
 * the start. A reminder whose time has already passed at registration is skipped, so a person who
 * registers the evening before gets the day-before (if still ahead) and hour reminders only.
 * Deterministic and pure: the caller supplies the clock.
 */

export const EVENT_REMINDER_KINDS = ['week', 'day', 'hour'] as const;
export type EventReminderKind = (typeof EVENT_REMINDER_KINDS)[number];

const BEFORE_MS: Readonly<Record<EventReminderKind, number>> = {
  week: 7 * 24 * 3_600_000,
  day: 24 * 3_600_000,
  hour: 3_600_000,
};

export interface DueReminder {
  readonly kind: EventReminderKind;
  readonly at: Date;
}

/** The reminders still ahead of `now`, soonest first. An event that has started has none. */
export function remindersFor(startsAt: Date, now: Date): readonly DueReminder[] {
  return EVENT_REMINDER_KINDS.map((kind) => ({
    kind,
    at: new Date(startsAt.getTime() - BEFORE_MS[kind]),
  }))
    .filter((r) => r.at.getTime() > now.getTime())
    .sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** The kinds whose time has come and which were not sent yet, for one registration. */
export function remindersDue(
  startsAt: Date,
  now: Date,
  registeredAt: Date,
  sent: ReadonlySet<EventReminderKind>,
): readonly EventReminderKind[] {
  if (now.getTime() >= startsAt.getTime()) return [];
  return EVENT_REMINDER_KINDS.filter((kind) => {
    const at = startsAt.getTime() - BEFORE_MS[kind];
    // Skipped when its time passed before the person registered; never sent twice.
    return at > registeredAt.getTime() && at <= now.getTime() && !sent.has(kind);
  });
}
