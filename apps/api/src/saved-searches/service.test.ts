import { describe, expect, it, vi } from 'vitest';

const FILTERS = { q: 'staff engineer', remote: ['remote'] };
const state = {
  rows: [] as unknown[],
  created: null as unknown,
  changed: null as unknown,
  deleted: true,
  audits: [] as { action: string; target: { type: string; id: string }; reason: string }[],
};
const row = (over: object = {}) => ({
  id: '0190f000-0000-7000-8000-0000000000b1',
  name: 'Staff engineer',
  filters: FILTERS,
  cadence: 'daily',
  byEmail: false,
  byPush: false,
  paused: false,
  createdAt: new Date('2026-12-31T10:00:00Z'),
  ...over,
});
vi.mock('@autopilot/db', () => ({
  SAVED_SEARCH_LIMIT: 25,
  listSavedSearches: () => Promise.resolve(state.rows),
  createSavedSearch: () => Promise.resolve(state.created),
  updateSavedSearch: () => Promise.resolve(state.changed),
  deleteSavedSearch: () => Promise.resolve(state.deleted),
}));
vi.mock('@autopilot/observability', () => ({
  writeAudit: (_tx: unknown, r: (typeof state.audits)[number]) => {
    state.audits.push(r);
    return Promise.resolve();
  },
}));

const { createSavedSearchService } = await import('./service.js');
const svc = createSavedSearchService();
const body = {
  name: 'Staff engineer',
  filters: {},
  cadence: 'daily',
  byEmail: false,
  byPush: false,
};

describe('saved search service (T-963)', () => {
  it('lists the stored searches with the filters read back and the time as text', async () => {
    state.rows = [row()];
    const out = await svc.list({}, 'u');
    expect(out.items[0]).toMatchObject({ name: 'Staff engineer', filters: FILTERS });
    expect(out.items[0]?.createdAt).toBe('2026-12-31T10:00:00.000Z');
  });

  it('a stored row that no longer reads back is an internal error, not a partial answer', async () => {
    state.rows = [row({ filters: { remote: ['moon'] } })];
    await expect(svc.list({}, 'u')).rejects.toMatchObject({ code: 'internal' });
  });

  it('create audits the id only, never the name or the filters', async () => {
    state.created = row();
    state.audits = [];
    await svc.create({}, 'u', { ...body, filters: FILTERS } as never);
    expect(state.audits).toEqual([
      {
        userId: 'u',
        actor: 'user:u',
        action: 'saved_search.create',
        target: { type: 'saved_search', id: '0190f000-0000-7000-8000-0000000000b1' },
        reason: 'user_request',
      },
    ]);
    expect(JSON.stringify(state.audits)).not.toContain('staff engineer');
    expect(JSON.stringify(state.audits)).not.toContain('Staff engineer');
  });

  it('a 26th search is a conflict, and nothing is audited', async () => {
    state.created = null;
    state.audits = [];
    await expect(svc.create({}, 'u', body as never)).rejects.toMatchObject({
      code: 'conflict',
      details: [{ code: 'saved_search_limit' }],
    });
    expect(state.audits).toEqual([]);
  });

  it('patch and delete of a search that is not the caller’s are not found and leave no audit row', async () => {
    state.changed = null;
    state.deleted = false;
    state.audits = [];
    await expect(svc.patch({}, 'u', 'x', { paused: true })).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(svc.remove({}, 'u', 'x')).rejects.toMatchObject({ code: 'not_found' });
    expect(state.audits).toEqual([]);
  });

  it('patch and delete audit as update and delete', async () => {
    state.changed = row({ paused: true });
    state.deleted = true;
    state.audits = [];
    await svc.patch({}, 'u', 'id1', { paused: true });
    await svc.remove({}, 'u', 'id2');
    expect(state.audits.map((a) => [a.action, a.target.id])).toEqual([
      ['saved_search.update', 'id1'],
      ['saved_search.delete', 'id2'],
    ]);
  });
});
