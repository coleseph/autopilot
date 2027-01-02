/** The saved-searches page lists each search, offers pause and delete, and saves a new one (T-963). */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { res: { ok: true, value: [] } as unknown };
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/saved-searches-api.js', () => ({
  loadSavedSearches: () => Promise.resolve(loads.res),
}));
vi.mock('./actions.js', () => ({
  createSavedSearchAction: () => Promise.resolve(),
  pauseSavedSearchAction: () => Promise.resolve(),
  deleteSavedSearchAction: () => Promise.resolve(),
}));

const { default: Page } = await import('./page.js');
const html = async (q: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await Page({ searchParams: Promise.resolve(q) }));
const item = (over: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Data <b>jobs',
  filters: { q: 'data engineer', remote: ['remote'], minPay: 150000 },
  cadence: 'daily',
  byEmail: true,
  byPush: false,
  paused: false,
  createdAt: '2027-01-01T00:00:00.000Z',
  ...over,
});

describe('saved searches page (T-963)', () => {
  beforeEach(() => {
    loads.res = { ok: true, value: [] };
  });

  it('says there are none, and offers the form', async () => {
    const out = await html();
    expect(out).toContain('You have no saved searches yet.');
    expect(out).toContain('Save search');
    expect(out).toContain('name="cadence"');
  });

  it('T-962 fills the form with the words and work styles of the search it came from, and ignores the rest', async () => {
    const out = await html({ q: 'data <b>engineer', remote: 'remote', minPay: '9' });
    expect(out).toContain('value="data &lt;b&gt;engineer"');
    expect(out).toMatch(/name="remote" checked="" value="remote"/);
    expect(out).toMatch(/name="remote" value="hybrid"\//);
  });

  it('lists a search as text with what it looks for and how it tells, with pause and delete', async () => {
    loads.res = { ok: true, value: [item()] };
    const out = await html();
    expect(out).toContain('Data &lt;b&gt;jobs');
    expect(out).toContain('&quot;data engineer&quot;, Remote, 150,000 or more a year');
    expect(out).toContain('in the app, by email');
    expect(out).toContain('Pause');
    expect(out).toContain('Delete');
  });

  it('a paused search says so and offers Resume', async () => {
    loads.res = { ok: true, value: [item({ paused: true })] };
    const out = await html();
    expect(out).toContain('(paused)');
    expect(out).toContain('Resume');
  });

  it('shows a notice or a closed failure text, never the raw error', async () => {
    expect(await html({ saved: '1' })).toContain('Saved.');
    expect(await html({ error: 'limit_reached' })).toContain('You can keep 25 saved searches');
    expect(await html({ error: 'weird' })).not.toContain('weird');
  });

  it('says why the list could not load', async () => {
    loads.res = { ok: false, reason: 'unavailable' };
    const out = await html();
    expect(out).toContain('We could not load your saved searches');
    expect(out).not.toContain('Save search');
  });
});
