import { TRANSITIONS } from '@autopilot/core';
import type { ApplicationEvent } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { sentTimeOf } from './sent-time.js';

const EVENTS = Object.keys(TRANSITIONS) as ApplicationEvent[];
const leadingTo = (target: string): ApplicationEvent[] =>
  EVENTS.filter((event) => TRANSITIONS[event].to === target);

// T-952: a new event that sends, added without its time, would make every cap and the check
// against a second application miss it. So this reads the table, not a list of its own.
describe('T-952: the time an application was sent follows the transition table', () => {
  it('every event that ends in submitted stores the time', () => {
    expect(leadingTo('submitted').length).toBeGreaterThan(0);
    const missing = leadingTo('submitted').filter((event) => !sentTimeOf(event).submittedAt);
    expect(missing).toEqual([]);
  });

  it('every event that takes a submit back clears it', () => {
    expect(leadingTo('undo').length).toBeGreaterThan(0);
    const kept = leadingTo('undo').filter((event) => sentTimeOf(event).submittedAt !== null);
    expect(kept).toEqual([]);
  });

  it('no other event touches it', () => {
    const own = new Set([...leadingTo('submitted'), ...leadingTo('undo')]);
    const touching = EVENTS.filter(
      (event) => !own.has(event) && 'submittedAt' in sentTimeOf(event),
    );
    expect(touching).toEqual([]);
  });
});
