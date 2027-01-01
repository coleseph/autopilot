import { describe, expect, it } from 'vitest';
import { EVENT_KINDS, EVENT_PLACES, eventLimits } from './limits.js';

describe('event sizes (T-837)', () => {
  it('match the table of docs/design/T-835.md section 1', () => {
    expect(eventLimits('fair', 'online')).toEqual({ attendees: 400, orgs: 20 });
    expect(eventLimits('fair', 'in_person')).toEqual({ attendees: 5000, orgs: 200 });
    expect(eventLimits('info_session', 'online')).toEqual({ attendees: 200, orgs: 1 });
    expect(eventLimits('panel', 'in_person')).toEqual({ attendees: 1000, orgs: 10 });
    expect(eventLimits('coffee_chats', 'both')).toEqual({ attendees: 400, orgs: 20 });
    expect(eventLimits('meetup', 'online')).toEqual({ attendees: 200, orgs: 20 });
    expect(eventLimits('meetup', 'in_person')).toEqual({ attendees: 1000, orgs: 50 });
  });

  it('keep online sessions under the Chime SDK quota of 250', () => {
    for (const kind of EVENT_KINDS)
      if (kind !== 'fair' && kind !== 'coffee_chats')
        expect(eventLimits(kind, 'online').attendees).toBeLessThanOrEqual(250);
  });

  it('give a room-and-online event the in-person size, never less than the online one', () => {
    for (const kind of EVENT_KINDS) {
      expect(eventLimits(kind, 'both')).toEqual(eventLimits(kind, 'in_person'));
      expect(eventLimits(kind, 'in_person').attendees).toBeGreaterThanOrEqual(
        eventLimits(kind, 'online').attendees,
      );
    }
    expect(EVENT_PLACES).toHaveLength(3);
  });
});
