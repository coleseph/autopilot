import { describe, expect, it } from 'vitest';
import { dayInZone, endOfDayInZone, isTimeZone } from './time-zone';

describe('T-847 AC 2: endOfDayInZone', () => {
  // [day, zone, expected instant]: the last second of that calendar day in that zone.
  const table: readonly (readonly [string, string | null, string])[] = [
    ['2026-12-18', 'UTC', '2026-12-18T23:59:59.000Z'],
    ['2026-12-18', null, '2026-12-18T23:59:59.000Z'],
    ['2026-12-18', 'not/azone', '2026-12-18T23:59:59.000Z'],
    // California in winter is UTC-8: the day ends at 07:59:59 UTC the next day.
    ['2026-12-18', 'America/Los_Angeles', '2026-12-19T07:59:59.000Z'],
    // Clock change 2027-03-14 (spring forward): the day itself is 23 hours; the day ends at UTC-7.
    ['2027-03-13', 'America/Los_Angeles', '2027-03-14T07:59:59.000Z'],
    ['2027-03-14', 'America/Los_Angeles', '2027-03-15T06:59:59.000Z'],
    // Clock change 2027-11-07 (fall back): day is 25 hours, ends at UTC-8.
    ['2027-11-06', 'America/Los_Angeles', '2027-11-07T06:59:59.000Z'],
    ['2027-11-07', 'America/Los_Angeles', '2027-11-08T07:59:59.000Z'],
    // East of UTC: the day ends before midnight UTC.
    ['2026-12-18', 'Asia/Kolkata', '2026-12-18T18:29:59.000Z'],
    ['2026-12-18', 'Pacific/Auckland', '2026-12-18T10:59:59.000Z'],
    // Leap day.
    ['2028-02-29', 'America/New_York', '2028-03-01T04:59:59.000Z'],
  ];
  it.each(table)('%s in %s', (day, zone, expected) => {
    expect(endOfDayInZone(day, zone).toISOString()).toBe(expected);
  });
  it('refuses a malformed day', () => {
    expect(() => endOfDayInZone('2026-13-01', 'UTC')).toThrow();
    expect(() => endOfDayInZone('tomorrow', 'UTC')).toThrow();
  });
  it('isTimeZone', () => {
    expect(isTimeZone('Europe/Berlin')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone(null)).toBe(false);
  });
});

describe('T-847 AC 2: dayInZone', () => {
  it('names the calendar day an instant falls on in the zone', () => {
    expect(dayInZone(new Date('2026-12-19T07:59:59Z'), 'America/Los_Angeles')).toBe('2026-12-18');
    expect(dayInZone(new Date('2026-12-18T18:29:59Z'), 'Asia/Kolkata')).toBe('2026-12-18');
    expect(dayInZone(new Date('2026-12-18T18:30:00Z'), 'Asia/Kolkata')).toBe('2026-12-19');
    expect(dayInZone(new Date('2026-12-18T23:59:59Z'), null)).toBe('2026-12-18');
  });
  it('is the inverse of endOfDayInZone', () => {
    for (const zone of ['America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Auckland', 'UTC'])
      for (const day of ['2027-03-14', '2027-11-07', '2028-02-29'])
        expect(dayInZone(endOfDayInZone(day, zone), zone)).toBe(day);
  });
});
