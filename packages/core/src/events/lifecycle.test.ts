import { describe, expect, it } from 'vitest';
import {
  acceptsRegistrations,
  canMoveEvent,
  EVENT_ACTORS,
  EVENT_STATES,
  moveNeedsReason,
  nextEventStates,
} from './lifecycle.js';

/** The table of docs/design/T-835.md section 2.1, one line per move. */
const TABLE: readonly (readonly [string, string, string])[] = [
  ['draft', 'checking', 'host'],
  ['checking', 'published', 'worker'],
  ['checking', 'held', 'worker'],
  ['published', 'live', 'worker'],
  ['published', 'held', 'worker'],
  ['live', 'ended', 'worker'],
  ['live', 'ended', 'host'],
  ['ended', 'reported', 'worker'],
  ['draft', 'cancelled', 'host'],
  ['checking', 'cancelled', 'host'],
  ['held', 'cancelled', 'host'],
  ['published', 'cancelled', 'host'],
];

describe('event life cycle (T-837)', () => {
  it('allows exactly the moves of the table, for every pair of states and actors', () => {
    for (const from of EVENT_STATES)
      for (const to of EVENT_STATES)
        for (const actor of EVENT_ACTORS)
          expect(canMoveEvent(from, to, actor), `${from} to ${to} by ${actor}`).toBe(
            TABLE.some(([f, t, a]) => f === from && t === to && a === actor),
          );
  });

  it('never leaves an end state, and no one moves a live event to cancelled yet', () => {
    for (const end of ['reported', 'cancelled'] as const)
      for (const actor of EVENT_ACTORS) expect(nextEventStates(end, actor)).toEqual([]);
    expect(canMoveEvent('live', 'cancelled', 'host')).toBe(false);
    expect(canMoveEvent('live', 'cancelled', 'worker')).toBe(false);
  });

  it('cannot skip a state or go back', () => {
    expect(canMoveEvent('draft', 'published', 'worker')).toBe(false);
    expect(canMoveEvent('draft', 'live', 'host')).toBe(false);
    expect(canMoveEvent('published', 'draft', 'host')).toBe(false);
    expect(canMoveEvent('ended', 'live', 'worker')).toBe(false);
  });

  it('asks for a reason on a hold or a cancel only', () => {
    expect(EVENT_STATES.filter(moveNeedsReason)).toEqual(['held', 'cancelled']);
  });

  it('accepts registrations only while published or live', () => {
    expect(EVENT_STATES.filter(acceptsRegistrations)).toEqual(['published', 'live']);
  });
});
