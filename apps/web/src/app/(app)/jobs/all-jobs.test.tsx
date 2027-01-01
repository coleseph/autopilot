/** T-962 AC 1, 2, 7: search before a profile exists, the address restores the search, job page. */
import type { ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  loadProfiles: vi.fn(),
  searchJobs: vi.fn(),
  loadRole: vi.fn(),
}));
vi.mock('../../../lib/job-search-api.js', () => api);
vi.mock('../../../lib/jobs-api.js', () => api);
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));

const { default: JobsPage } = await import('./page.js');
const { default: RolePage } = await import('./role/[roleId]/page.js');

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
