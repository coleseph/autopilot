import { describe, expect, it } from 'vitest';
import { calendarFile, googleCalendarLink } from './calendar.js';
import { remindersDue, remindersFor } from './reminders.js';
import { whenText } from './when.js';

const start = new Date('2027-03-15T17:00:00Z');
const H = 3_600_000;

describe('T-837 reminders', () => {
  it('lists a week, a day and an hour before a start that is far ahead', () => {
    const r = remindersFor(start, new Date('2027-03-01T00:00:00Z'));
    expect(r.map((x) => x.kind)).toEqual(['week', 'day', 'hour']);
    expect(r[2]?.at.toISOString()).toBe('2027-03-15T16:00:00.000Z');
  });
  it('skips a reminder whose time has passed at registration', () => {
    const r = remindersFor(start, new Date(start.getTime() - 5 * H));
    expect(r.map((x) => x.kind)).toEqual(['hour']);
    expect(remindersFor(start, start)).toEqual([]);
  });
  it('never sends one twice and none after the start', () => {
    const reg = new Date(start.getTime() - 30 * 24 * H);
    const now = new Date(start.getTime() - 23 * H);
    expect(remindersDue(start, now, reg, new Set())).toEqual(['week', 'day']);
    expect(remindersDue(start, now, reg, new Set(['week', 'day']))).toEqual([]);
    expect(remindersDue(start, new Date(start.getTime() + 1), reg, new Set())).toEqual([]);
  });
  it('does not send a reminder whose time was before the person registered', () => {
    const reg = new Date(start.getTime() - 3 * H);
    expect(remindersDue(start, new Date(start.getTime() - 30 * 60_000), reg, new Set())).toEqual([
      'hour',
    ]);
  });
});

describe('T-837 local time across a clock change', () => {
  const zone = 'America/New_York';
  it('keeps the instant and moves the wall time when the clocks change', () => {
    const before = whenText(new Date('2027-03-13T17:00:00Z'), zone, zone, false).local; // EST
    const after = whenText(new Date('2027-03-15T17:00:00Z'), zone, zone, false).local; // EDT
    expect(before).toContain('12:00 PM');
    expect(before).toContain('EST');
    expect(after).toContain('1:00 PM');
    expect(after).toContain('EDT');
  });
  it('shows the event zone too for an in-person event in another zone', () => {
    const w = whenText(start, 'Europe/London', 'America/Los_Angeles', true);
    expect(w.local).toContain('5:00 PM');
    expect(w.eventZone).toContain('10:00 AM');
    expect(whenText(start, 'Europe/London', 'America/Los_Angeles', false).eventZone).toBeNull();
  });
  it('a viewer in the same zone as the event sees one time', () => {
    expect(whenText(start, zone, zone, true).eventZone).toBeNull();
  });
});

describe('T-837 calendar file', () => {
  const base = {
    registrationId: '11111111-2222-3333-4444-555555555555',
    sequence: 0,
    title: 'Spring fair, with friends; come',
    startsAt: start,
    endsAt: new Date(start.getTime() + 2 * H),
    now: new Date('2027-03-01T00:00:00Z'),
  };
  it('uses UTC instants, a fixed UID and escapes text', () => {
    const f = calendarFile({ ...base, location: 'Hall 1, Main St' });
    expect(f).toContain('UID:11111111-2222-3333-4444-555555555555@events.autopilot\r\n');
    expect(f).toContain('DTSTART:20270315T170000Z\r\n');
    expect(f).toContain('DTEND:20270315T190000Z\r\n');
    expect(f).toContain('SUMMARY:Spring fair\\, with friends\\; come\r\n');
    expect(f).toContain('LOCATION:Hall 1\\, Main St\r\n');
    expect(f.endsWith('END:VCALENDAR\r\n')).toBe(true);
  });
  it('rises in SEQUENCE and cancels with the same UID', () => {
    const a = calendarFile({ ...base, sequence: 1, startsAt: new Date(start.getTime() + H) });
    const c = calendarFile({ ...base, sequence: 2, cancelled: true });
    expect(a).toContain('SEQUENCE:1');
    expect(c).toContain('SEQUENCE:2');
    expect(c).toContain('METHOD:CANCEL');
    expect(c).toContain('STATUS:CANCELLED');
    expect(c).toContain('UID:11111111-2222-3333-4444-555555555555@events.autopilot');
  });
  it('folds long lines at 75 octets and keeps multi-byte characters whole', () => {
    const f = calendarFile({ ...base, description: 'é'.repeat(80) });
    for (const line of f.split('\r\n'))
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(f.replace(/\r\n /g, '')).toContain('DESCRIPTION:' + 'é'.repeat(80));
  });
  it('links to Google Calendar with the same instants', () => {
    const l = googleCalendarLink(base);
    expect(l).toContain('dates=20270315T170000Z%2F20270315T190000Z');
  });
});
