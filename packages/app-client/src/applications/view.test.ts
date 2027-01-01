import { describe, expect, it } from 'vitest';
import { APPLICATION_STATES, type ApplicationState } from '@autopilot/contracts';
import {
  ACTOR_LABEL,
  STATE_LABEL,
  buildTable,
  columnOf,
  isApplicationId,
  isHandBack,
  nextStepOf,
  ownSendOffered,
  stateTone,
  type NextStep,
} from './view.js';

/** Web's detail page before T-918: review for these three states, the copy sheet for manual_prep. */
const REVIEWABLE: ReadonlySet<ApplicationState> = new Set([
  'awaiting_review',
  'approved',
  'needs_you',
]);

describe('application next step (T-918 AC 2)', () => {
  it('every state has a label, a column and the next step web shows', () => {
    for (const state of APPLICATION_STATES) {
      expect(STATE_LABEL[state], state).toMatch(/\S/u);
      expect(columnOf(state).label, state).toMatch(/\S/u);
      const expected: NextStep | null = REVIEWABLE.has(state)
        ? { kind: 'review', label: 'Open the review screen' }
        : state === 'manual_prep'
          ? { kind: 'copy', label: 'Open the copy sheet' }
          : null;
      expect(nextStepOf({ state, postingUnderReview: false }), state).toEqual(expected);
    }
  });

  it('a posting under review offers no next step in any state (CO-16)', () => {
    for (const state of APPLICATION_STATES)
      expect(nextStepOf({ state, postingUnderReview: true }), state).toBeNull();
  });

  it('only needs_you is marked for attention', () => {
    for (const state of APPLICATION_STATES)
      expect(stateTone(state), state).toBe(state === 'needs_you' ? 'attention' : 'neutral');
  });

  it('names who acted as web does', () => {
    expect(ACTOR_LABEL).toEqual({ you: 'You', system: 'Autopilot', agent: 'Agent (draft only)' });
  });
});

describe('application ids (web detail page rule)', () => {
  it('accepts a UUID and nothing else', () => {
    expect(isApplicationId('01a2aca6-545a-74db-862b-f88a88800e4a')).toBe(true);
    for (const bad of ['', 'abc', '../x', '01a2aca6-545a-74db-862b-f88a88800e4a/x', 7, undefined])
      expect(isApplicationId(bad), String(bad)).toBe(false);
  });
});

describe('pipeline table sorting (T-905)', () => {
  const row = (id: string, company: string, strength: number | null, updatedAt: string) =>
    ({ id, company, strength, updatedAt }) as never;
  const rows = [
    row('b', 'Zed', null, '2026-12-01T00:00:00.000Z'),
    row('a', 'Acme', 40, '2026-12-03T00:00:00.000Z'),
    row('c', 'Acme', 90, '2026-12-02T00:00:00.000Z'),
  ];
  const ids = (sort: 'updated' | 'strength' | 'company') =>
    buildTable(rows, sort).map((r) => (r as unknown as { id: string }).id);
  it('sorts by strength with none last, by company then id, and by newest update', () => {
    expect(ids('strength')).toEqual(['c', 'a', 'b']);
    expect(ids('company')).toEqual(['a', 'c', 'b']);
    expect(ids('updated')).toEqual(['a', 'c', 'b']);
  });
});

describe('sending it yourself after the runner stopped (T-759)', () => {
  it('T-759 AC 4: only an application handed back by an automatic attempt, waiting in review, is offered the link and the answers', () => {
    for (const state of APPLICATION_STATES) {
      const offered = state === 'awaiting_review' || state === 'approved';
      expect(
        [state, ownSendOffered({ state, postingUnderReview: false, handedBack: true })],
        state,
      ).toEqual([state, offered]);
      // Never for an application that was always the person's own One-tap, in any state.
      expect(ownSendOffered({ state, postingUnderReview: false, handedBack: false })).toBe(false);
      expect(ownSendOffered({ state, postingUnderReview: false })).toBe(false);
      // CO-16: a posting under review is never opened to fill.
      expect(ownSendOffered({ state, postingUnderReview: true, handedBack: true })).toBe(false);
    }
  });

  it('T-759 AC 4: the hand-back is the stop before the click or the interruption after it, and no other move', () => {
    for (const from of [null, ...APPLICATION_STATES]) {
      for (const to of APPLICATION_STATES) {
        const expected =
          (from === 'auto_ready' && to === 'awaiting_review') ||
          (from === 'submitting' && to === 'needs_you');
        expect([from, to, isHandBack(from, to)]).toEqual([from, to, expected]);
      }
    }
  });
});
