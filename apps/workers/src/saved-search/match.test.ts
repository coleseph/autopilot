import type { DataAccess } from '@autopilot/db';
import { originIt } from '@autopilot/observability/testing';
import { describe, expect, it as vitestIt, vi } from 'vitest';

const state = {
  due: [] as { searches: { id: string }[]; skipped: number }[],
  matched: [] as string[],
  ceiling: 100,
  boardDue: [] as string[][],
  boardsListed: [] as string[],
};
vi.mock('@autopilot/db', () => ({
  indexCeiling: () => Promise.resolve(state.ceiling),
  dueSavedSearches: () => Promise.resolve(state.due.shift() ?? { searches: [], skipped: 0 }),
  matchSavedSearch: (_tx: unknown, s: { id: string }) => {
    state.matched.push(s.id);
    return Promise.resolve(2);
  },
  dueBoardSearches: () => Promise.resolve((state.boardDue.shift() ?? []).map((id) => ({ id }))),
  refreshSearchBoards: (_tx: unknown, s: { id: string }) => {
    state.boardsListed.push(s.id);
    return Promise.resolve();
  },
}));

const { runSavedSearchBoards, runSavedSearchMatch } = await import('./match.js');
const it = originIt(vitestIt);

function data() {
  const scopes: string[] = [];
  const withSystemTx = vi.fn((req: { scope: string }, fn: (tx: unknown) => Promise<unknown>) => {
    scopes.push(req.scope);
    return fn({});
  });
  return { data: { withSystemTx } as unknown as DataAccess, scopes };
}

describe('saved-search.match job (T-963 part 2)', () => {
  it('takes one ceiling, then brings every due search up to it in the saved_search_match scope', async () => {
    state.due = [
      { searches: [{ id: 'a' }, { id: 'b' }], skipped: 0 },
      { searches: [{ id: 'c' }], skipped: 0 },
    ];
    state.matched = [];
    const d = data();
    const out = await runSavedSearchMatch({ data: d.data, batch: 2 });
    expect(out).toEqual({ batches: 2, searches: 3, skipped: 0, alerts: 6 });
    expect(state.matched).toEqual(['a', 'b', 'c']);
    expect(new Set(d.scopes)).toEqual(new Set(['saved_search_match']));
    expect(d.scopes).toHaveLength(3); // the ceiling, then two batches
  });

  it('stops when nothing is due, and when the signal aborts, leaving the rest for the next run', async () => {
    state.due = [];
    expect(await runSavedSearchMatch({ data: data().data })).toEqual({
      batches: 0,
      searches: 0,
      skipped: 0,
      alerts: 0,
    });
    state.due = [{ searches: [{ id: 'a' }], skipped: 0 }];
    const ctl = new AbortController();
    ctl.abort();
    expect(await runSavedSearchMatch({ data: data().data }, { signal: ctl.signal })).toEqual({
      batches: 0,
      searches: 0,
      skipped: 0,
      alerts: 0,
    });
  });

  it('a full batch asks for another; the batch cap ends a long run', async () => {
    state.due = [
      { searches: [{ id: 'a' }], skipped: 0 },
      { searches: [{ id: 'b' }], skipped: 0 },
      { searches: [{ id: 'c' }], skipped: 0 },
    ];
    const out = await runSavedSearchMatch({ data: data().data, batch: 1, maxBatches: 2 });
    expect(out.batches).toBe(2);
  });
});

describe('saved-search boards pass (T-963 board demand)', () => {
  it('lists the boards of every due search in the saved_search_match scope, a batch at a time', async () => {
    state.boardDue = [['a', 'b'], ['c']];
    state.boardsListed = [];
    const d = data();
    expect(await runSavedSearchBoards({ data: d.data, batch: 2 })).toBe(3);
    expect(state.boardsListed).toEqual(['a', 'b', 'c']);
    expect(new Set(d.scopes)).toEqual(new Set(['saved_search_match']));
    expect(d.scopes).toHaveLength(2);
  });

  it('does nothing when no search is due, and stops when the signal aborts or the batch cap is met', async () => {
    state.boardDue = [];
    state.boardsListed = [];
    expect(await runSavedSearchBoards({ data: data().data })).toBe(0);
    state.boardDue = [['a']];
    const ctl = new AbortController();
    ctl.abort();
    expect(await runSavedSearchBoards({ data: data().data }, { signal: ctl.signal })).toBe(0);
    expect(state.boardsListed).toEqual([]);
    state.boardDue = [['a'], ['b'], ['c']];
    expect(await runSavedSearchBoards({ data: data().data, batch: 1, maxBatches: 2 })).toBe(2);
    expect(state.boardsListed).toEqual(['a', 'b']);
  });
});
