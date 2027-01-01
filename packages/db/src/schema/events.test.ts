/**
 * T-837 part 1 (with the T-965 wall): the candidate tables of the event schema carry no foreign key
 * to the employer-side tables, read from the Drizzle schema itself. The database half is in
 * events.int.test.ts.
 */
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import {
  eventBoothJobs,
  eventBookings,
  eventWaitlist,
  eventBooths,
  eventOrgs,
  eventRegistrations,
  eventSessions,
  eventSlots,
  events,
} from './events.js';

const edges = (t: PgTable) => {
  const cfg = getTableConfig(t);
  return cfg.foreignKeys.map((fk) => getTableConfig(fk.reference().foreignTable).name).sort();
};

describe('T-837 event tables in the Drizzle schema', () => {
  it('the candidate tables point at no event, slot or employer table', () => {
    for (const t of [eventRegistrations, eventBookings, eventWaitlist])
      expect(
        edges(t).filter((n) => n === 'events' || n === 'event_slots' || n.startsWith('employer_')),
      ).toEqual([]);
  });

  it('the host side points at no candidate table', () => {
    for (const t of [events, eventOrgs, eventBooths, eventBoothJobs, eventSessions, eventSlots])
      expect(
        edges(t).filter(
          (n) => n === 'event_registrations' || n === 'event_bookings' || n === 'event_waitlist',
        ),
      ).toEqual([]);
  });

  it('every table names its indexes and checks', () => {
    for (const t of [
      events,
      eventOrgs,
      eventBooths,
      eventSessions,
      eventSlots,
      eventRegistrations,
      eventBookings,
    ]) {
      const cfg = getTableConfig(t);
      expect(cfg.checks.length + cfg.indexes.length + cfg.uniqueConstraints.length).toBeGreaterThan(
        0,
      );
    }
  });
});
