/**
 * Event times in the person's own zone (docs/design/T-835.md 4.1). `starts_at` is an instant and
 * the zone is only how it is shown, so a clock change between two dates moves the wall time, never
 * the instant. An in-person event shows the event's zone as well.
 */

export interface WhenText {
  readonly local: string;
  readonly eventZone: string | null;
}

const fmt = (at: Date, zone: string): string =>
  new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(at);

export function whenText(
  startsAt: Date,
  viewerZone: string,
  eventZone: string,
  inPerson: boolean,
): WhenText {
  const local = fmt(startsAt, viewerZone);
  return {
    local,
    eventZone: inPerson && eventZone !== viewerZone ? fmt(startsAt, eventZone) : null,
  };
}
