import { describe, expect, it } from 'vitest';
import { APPLICATION_STATES } from '@autopilot/contracts';
import {
  PIPELINE_COLUMNS,
  SORT_OPTIONS,
  STATE_LABEL,
  buildTable,
  columnOf,
  nextActionFor,
  parseSort,
  type PipelineApplication,
} from './view.js';

const app = (state: PipelineApplication['state'], under = false) => ({
  state,
  postingUnderReview: under,
});

describe('application states, labels and next steps (T-918 D6)', () => {
  it('T-918 AC 2: every application state has a label, a column and a defined next step', () => {
    for (const state of APPLICATION_STATES) {
      expect(STATE_LABEL[state]).toBeTruthy();
      expect(PIPELINE_COLUMNS).toContain(columnOf(state));
      const next = nextActionFor(app(state));
      expect(next === null || next.label.length > 0).toBe(true);
    }
  });

  it('T-918 AC 2: the states that offer review or the copy sheet are exactly the web ones', () => {
    const review = APPLICATION_STATES.filter((s) => nextActionFor(app(s))?.kind === 'review');
    const copy = APPLICATION_STATES.filter((s) => nextActionFor(app(s))?.kind === 'copy_sheet');
    expect(review).toEqual(['awaiting_review', 'approved', 'needs_you']);
    expect(copy).toEqual(['manual_prep']);
  });

  it('T-918 AC 2: a posting under review offers no next step in any state', () => {
    for (const state of APPLICATION_STATES) expect(nextActionFor(app(state, true))).toBeNull();
  });
});

describe('sort choices (T-918 D3)', () => {
  it('lists every sort key once, and each one parses back to itself', () => {
    const keys = SORT_OPTIONS.map((o) => o.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const o of SORT_OPTIONS) {
      expect(o.label).toBeTruthy();
      expect(parseSort(o.key)).toBe(o.key);
    }
    expect(buildTable([], 'updated')).toEqual([]);
  });
});
