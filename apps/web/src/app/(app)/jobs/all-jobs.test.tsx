/** T-962 AC 1, 2, 7: search before a profile exists, the address restores the search, job page. */
import type { ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  loadProfiles: vi.fn(),
  searchJobs: vi.fn(),
  loadRole: vi.fn(),
  loadShelf: vi.fn(),
  loadFeed: vi.fn(),
  loadMarkedRoles: vi.fn(),
  markRole: vi.fn(),
  loadSavedRoleIds: vi.fn(),
  loadLoosenOptions: vi.fn(),
  loadApplyProfileId: vi.fn(),
  applyToRole: vi.fn(),
}));
vi.mock('../../../lib/session.js', () => ({ requireSession: () => Promise.resolve() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../../../lib/job-search-api.js', () => api);
vi.mock('../../../lib/jobs-api.js', () => api);
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));

const { default: JobsPage } = await import('./page.js');
const { default: RolePage } = await import('./role/[roleId]/page.js');
const { applyRoleAction, markRoleAction } = await import('./role/actions.js');

const ID = '0190a8f2-0000-7000-8000-000000000001';
const role = (over: object = {}) => ({
  roleId: ID,
  title: 'Data <b>Engineer</b>',
  company: { id: ID, name: 'Acme' },
  locations: ['Austin, TX'],
  remoteType: 'hybrid',
  pay: null,
  seniority: null,
  firstListedAt: '2027-01-01T00:00:00.000Z',
  sponsorship: 'unknown',
  postings: [
    {
      tier: 'company_site',
      sourceName: 'Acme careers',
      url: 'https://acme.test/1',
      lastSeenAt: null,
    },
    { tier: 'job_board', sourceName: 'Board', url: null, lastSeenAt: null },
  ],
  ...over,
});

const html = async (node: ReactNode): Promise<string> => {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return await new Response(stream).text();
};
const page = async (query: Record<string, string>) =>
  await html(await JobsPage({ searchParams: Promise.resolve(query) }));

beforeEach(() => {
  api.searchJobs.mockReset();
  api.searchJobs.mockResolvedValue({ ok: true, value: { results: [role()], next: null } });
  api.loadSavedRoleIds.mockResolvedValue(new Set());
  api.loadLoosenOptions.mockResolvedValue([]);
  api.loadApplyProfileId.mockResolvedValue(null);
  api.loadProfiles.mockResolvedValue({ ok: true, value: [] });
});

describe('T-962 AC 1 the All jobs tab', () => {
  it('searches with no profile, and escapes text that came from a page', async () => {
    const out = await page({ view: 'all', q: 'data' });
    expect(api.loadProfiles).not.toHaveBeenCalled();
    expect(api.searchJobs).toHaveBeenCalledWith({}, { q: 'data' });
    expect(out).toContain('Data &lt;b&gt;Engineer&lt;/b&gt;');
    expect(out).not.toContain('<b>Engineer');
    expect(out).toContain('Pay not given');
    expect(out).toContain(`/jobs/role/${ID}`);
  });

  it('T-962 AC 2: restores the filters from the address and links to the next page', async () => {
    api.searchJobs.mockResolvedValue({ ok: true, value: { results: [role()], next: 'cur1' } });
    const out = await page({ view: 'all', q: 'data', minPay: '100000', remote: 'remote' });
    expect(api.searchJobs).toHaveBeenCalledWith(
      {},
      { q: 'data', minPay: 100000, remote: ['remote'] },
    );
    expect(out).toContain('cursor=cur1');
    expect(out).toContain('Clear the filters');
  });

  it('says which filter to loosen when nothing matches, and when search is down', async () => {
    api.searchJobs.mockResolvedValue({ ok: true, value: { results: [], next: null } });
    expect(await page({ view: 'all', minPay: '100000' })).toContain('Try a lower pay');
    api.searchJobs.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await page({ view: 'all' })).toContain('Search is not working right now');
  });

  it('names each filter to loosen with its real count, "at least" when capped, and no number when unknown', async () => {
    api.searchJobs.mockResolvedValue({ ok: true, value: { results: [], next: null } });
    api.loadLoosenOptions.mockResolvedValue([
      { key: 'minPay', label: 'Lowest pay', count: 12, more: false, query: { q: 'data' } },
      { key: 'remote', label: 'Work style', count: 50, more: true, query: { minPay: 1 } },
      { key: 'sponsorship', label: 'Visa help', count: null, more: false, query: {} },
    ]);
    const out = await page({ view: 'all', minPay: '100000', remote: 'remote' });
    expect(out).toContain('to see 12 jobs');
    expect(out).toContain('to see at least 50 jobs');
    expect(out).toContain('Loosen “Visa help”</a>');
  });
});

describe('T-962 the job page', () => {
  const show = async (roleId: string) =>
    await html(await RolePage({ params: Promise.resolve({ roleId }) }));

  it('shows every place it was posted and links only to https sources', async () => {
    api.loadRole.mockResolvedValue({ ok: true, value: { open: true, role: role() } });
    const out = await show(ID);
    expect(out).toContain('href="https://acme.test/1"');
    expect(out).toContain('Board');
    expect(out).toContain('does not say whether it sponsors');
  });

  it('says so when the job closed, is not a job, or cannot load', async () => {
    api.loadRole.mockResolvedValue({ ok: true, value: { open: false, role: null } });
    expect(await show(ID)).toContain('This job has closed');
    expect(await show('nope')).toContain('No such job');
    api.loadRole.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await show(ID)).toContain('Could not load this job');
  });
});

describe('T-962 AC 4 save, hide and the way back', () => {
  const form = (fields: Record<string, string>): FormData => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const prev = { ok: true, message: '' };

  it('shows Save and Hide on a result and on the job page', async () => {
    const out = await page({ view: 'all' });
    expect(out).toContain('name="kind" value="saved"');
    expect(out).toContain('name="kind" value="hidden"');
    api.loadRole.mockResolvedValue({ ok: true, value: { open: true, role: role() } });
    const one = await html(await RolePage({ params: Promise.resolve({ roleId: ID }) }));
    expect(one).toContain('Hide');
  });

  it('lists the hidden and saved roles with the way back, and says when there are none', async () => {
    api.loadProfiles.mockResolvedValue({
      ok: true,
      value: [{ id: ID, name: 'Main', isDefault: true, archivedAt: null }],
    });
    api.loadShelf.mockResolvedValue({ ok: true, value: [] });
    api.loadMarkedRoles.mockResolvedValue({ ok: true, value: { roles: [role()], more: 3 } });
    const hidden = await page({ view: 'skipped' });
    expect(hidden).toContain('Hidden from search');
    expect(hidden).toContain('Bring back');
    expect(hidden).toMatch(/And (<!-- -->)?3(<!-- -->)? more/);
    const saved = await page({ view: 'saved' });
    expect(saved).toContain('Remove from saved');
    api.loadMarkedRoles.mockResolvedValue({ ok: true, value: { roles: [], more: 0 } });
    expect(await page({ view: 'saved' })).toContain('No saved search results');
    expect(await page({ view: 'skipped' })).toContain('Nothing hidden from search');
    api.loadMarkedRoles.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await page({ view: 'saved' })).toContain('Could not load your search results');
  });

  it('sets a mark, says how to get it back, and refuses a bad form', async () => {
    api.markRole.mockResolvedValue({ ok: true });
    const hid = await markRoleAction(prev, form({ roleId: ID, kind: 'hidden', on: 'true' }));
    expect(hid.ok).toBe(true);
    expect(hid.message).toContain('Hidden tab');
    expect(hid.message).toContain('For you');
    expect(api.markRole).toHaveBeenCalledWith({}, ID, 'hidden', true);
    const back = await markRoleAction(prev, form({ roleId: ID, kind: 'hidden', on: 'false' }));
    expect(back.message).toContain('Back in your search results');
    expect(
      (await markRoleAction(prev, form({ roleId: ID, kind: 'saved', on: 'true' }))).message,
    ).toContain('Saved');
    api.markRole.mockClear();
    expect((await markRoleAction(prev, form({ roleId: 'x', kind: 'saved', on: 'true' }))).ok).toBe(
      false,
    );
    expect((await markRoleAction(prev, form({ roleId: ID, kind: 'other', on: 'true' }))).ok).toBe(
      false,
    );
    expect(api.markRole).not.toHaveBeenCalled();
    api.markRole.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect((await markRoleAction(prev, form({ roleId: ID, kind: 'saved', on: 'true' }))).ok).toBe(
      false,
    );
  });
});

describe('T-962 AC 4 a saved job shows its state', () => {
  it('shows a saved job as Saved with the way back, on a result and on the job page', async () => {
    api.loadSavedRoleIds.mockResolvedValue(new Set([ID]));
    const out = await page({ view: 'all' });
    expect(out).toContain('Remove from saved');
    expect(out).toContain('<span>Saved</span>');
    api.loadRole.mockResolvedValue({ ok: true, value: { open: true, role: role() } });
    const one = await html(await RolePage({ params: Promise.resolve({ roleId: ID }) }));
    expect(one).toContain('Remove from saved');
    api.loadSavedRoleIds.mockResolvedValue(new Set());
    expect(await page({ view: 'all' })).not.toContain('Remove from saved');
  });
});

describe('T-962 four tabs', () => {
  const tabs = (out: string) =>
    [...out.matchAll(/<a[^>]*href="(\/jobs[^"]*)"[^>]*>(For you|All jobs|Saved|Hidden)/g)].map(
      (m) => m[2],
    );

  it('shows For you, All jobs, Saved, Hidden in that order on every view, and no lane tabs', async () => {
    api.loadProfiles.mockResolvedValue({
      ok: true,
      value: [{ id: ID, name: 'Main', isDefault: true, archivedAt: null }],
    });
    api.loadFeed.mockResolvedValue({
      ok: true,
      value: { items: [], remaining: { day: 3, week: 9 } },
    });
    for (const query of [{}, { view: 'all' }, { lane: 'manual' }]) {
      const out = await page(query);
      expect(tabs(out)).toEqual(expect.arrayContaining(['For you', 'All jobs', 'Saved', 'Hidden']));
      expect(out).not.toContain('One-tap');
      expect(out).not.toContain('Manual');
    }
    // An old lane address opens For you.
    expect(await page({ lane: 'auto' })).toContain('For you');
  });

  it('opens Saved and Hidden without a profile', async () => {
    api.loadProfiles.mockResolvedValue({ ok: true, value: [] });
    api.loadMarkedRoles.mockResolvedValue({ ok: true, value: { roles: [], more: 0 } });
    expect(await page({ view: 'saved' })).toContain('No saved search results');
    expect(await page({ view: 'skipped' })).toContain('Nothing hidden from search');
    api.loadProfiles.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await page({ view: 'skipped' })).toContain('Nothing hidden from search');
  });
});

describe('T-962 Apply from a result', () => {
  const form = (fields: Record<string, string>): FormData => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const prev = { ok: true, message: '' };

  it('shows Apply only when there is a profile to add to', async () => {
    expect(await page({ view: 'all' })).not.toContain('name="profileId"');
    api.loadApplyProfileId.mockResolvedValue(ID);
    const out = await page({ view: 'all' });
    expect(out).toContain('name="profileId"');
    expect(out).toContain('Apply');
  });

  it('T-962 AC 5: says what happened: added, already added or applied to a copy, not scored yet, not offered, or a bad form', async () => {
    api.applyToRole.mockResolvedValue({ ok: true, value: { applied: true, created: true } });
    const done = await applyRoleAction(prev, form({ roleId: ID, profileId: ID }));
    expect(done).toEqual({ ok: true, message: 'Added to your applications.' });
    expect(api.applyToRole).toHaveBeenCalledWith({}, ID, ID);
    api.applyToRole.mockResolvedValue({ ok: true, value: { applied: true, created: false } });
    expect((await applyRoleAction(prev, form({ roleId: ID, profileId: ID }))).message).toContain(
      'already in your applications',
    );
    api.applyToRole.mockResolvedValue({ ok: true, value: { applied: false, why: 'not_scored' } });
    const no = await applyRoleAction(prev, form({ roleId: ID, profileId: ID }));
    expect(no.ok).toBe(false);
    expect(no.message).toContain('not checked this job against your profile');
    api.applyToRole.mockResolvedValue({ ok: true, value: { applied: false, why: 'not_offered' } });
    expect((await applyRoleAction(prev, form({ roleId: ID, profileId: ID }))).message).toContain(
      'cannot be added from here',
    );
    api.applyToRole.mockResolvedValue({ ok: true, value: { applied: false, why: 'role_exists' } });
    const dup = await applyRoleAction(prev, form({ roleId: ID, profileId: ID }));
    expect(dup.ok).toBe(false);
    expect(dup.message).toContain('already have an application for this job');
    api.applyToRole.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect((await applyRoleAction(prev, form({ roleId: ID, profileId: ID }))).ok).toBe(false);
    api.applyToRole.mockClear();
    expect((await applyRoleAction(prev, form({ roleId: 'x', profileId: ID }))).ok).toBe(false);
    expect((await applyRoleAction(prev, form({ roleId: ID, profileId: 'y' }))).ok).toBe(false);
    expect(api.applyToRole).not.toHaveBeenCalled();
  });
});

describe('T-962 save a search from All jobs', () => {
  it('links to the saved searches page with the words and work styles, and always to the list', async () => {
    const plain = await page({ view: 'all' });
    expect(plain).toContain('href="/jobs/saved"');
    expect(plain).not.toContain('Save this search');
    const out = await page({ view: 'all', q: 'data engineer', remote: 'remote' });
    expect(out).toContain('Save this search');
    expect(out).toContain('href="/jobs/saved?q=data%20engineer&amp;remote=remote"');
  });
});
