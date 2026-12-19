import { APPLICATION_STATES } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { FIXTURE_PIPELINE } from './fixture.js';
import {
  ALL_STATES_COVERED,
  PIPELINE_COLUMNS,
  STATE_LABEL,
  applyFilter,
  buildBoard,
  buildTable,
  clampScore,
  columnOf,
  parseSort,
  parseView,
  profilesOf,
} from './view.js';

describe('pipeline columns (AC 1)', () => {
  it('puts every state of the state machine in exactly one column', () => {
    expect(ALL_STATES_COVERED).toBe(true);
    for (const s of APPLICATION_STATES) {
      expect(
        PIPELINE_COLUMNS.filter((c) => c.states.includes(s)),
        s,
      ).toHaveLength(1);
      expect(STATE_LABEL[s]).toBeTruthy();
    }
    const listed = PIPELINE_COLUMNS.flatMap((c) => c.states);
    expect(listed).toHaveLength(APPLICATION_STATES.length);
  });

  it('the board keeps every application, in every column, newest first', () => {
    const board = buildBoard(FIXTURE_PIPELINE);
    expect(board.map((b) => b.column.id)).toEqual(PIPELINE_COLUMNS.map((c) => c.id));
    expect(board.flatMap((b) => b.items)).toHaveLength(FIXTURE_PIPELINE.length);
    for (const b of board)
      expect(b.items.map((a) => a.updatedAt)).toEqual(
        [...b.items.map((a) => a.updatedAt)].sort().reverse(),
      );
  });
});

describe('filters and sorting', () => {
  it('filters by profile and stage; empty filters keep everything', () => {
    expect(applyFilter(FIXTURE_PIPELINE, {})).toHaveLength(FIXTURE_PIPELINE.length);
    const p = profilesOf(FIXTURE_PIPELINE)[0] ?? '';
    const byProfile = applyFilter(FIXTURE_PIPELINE, { profile: p });
    expect(byProfile.length).toBeGreaterThan(0);
    expect(byProfile.every((a) => a.profile === p)).toBe(true);
    const byCol = applyFilter(FIXTURE_PIPELINE, { column: 'closed' });
    expect(byCol.map((a) => columnOf(a.state).id)).toEqual(Array(byCol.length).fill('closed'));
  });

  it('sorts by strength, company and recency, without mutating the input', () => {
    const copy = [...FIXTURE_PIPELINE];
    const s = buildTable(FIXTURE_PIPELINE, 'strength');
    expect(s.map((a) => a.strength ?? -1)).toEqual(
      [...s.map((a) => a.strength ?? -1)].sort((a, b) => b - a),
    );
    const c = buildTable(FIXTURE_PIPELINE, 'company');
    expect(c.map((a) => a.company)).toEqual(
      [...c.map((a) => a.company)].sort((a, b) => a.localeCompare(b)),
    );
    expect(FIXTURE_PIPELINE).toEqual(copy);
  });

  it('parses query values defensively', () => {
    expect(parseSort('nope')).toBe('updated');
    expect(parseSort('strength')).toBe('strength');
    expect(parseView(undefined)).toBe('board');
    expect(parseView('table')).toBe('table');
    expect(clampScore(150)).toBe(100);
    expect(clampScore(-3)).toBe(0);
    expect(clampScore(Number.NaN)).toBe(0);
  });

  it('linked emails carry no subject or body field', () => {
    for (const a of FIXTURE_PIPELINE)
      for (const e of a.emails)
        expect(Object.keys(e).sort()).toEqual(['id', 'kindLabel', 'receivedAt']);
  });
});
