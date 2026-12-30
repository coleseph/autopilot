/** The Add a company page shows the form, what happened to the last request, and the user's list. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CompanyPageRequest } from '../../../../lib/company-pages-api.js';

type Loaded = { ok: true; value: CompanyPageRequest[] } | { ok: false; reason: string };
const loaded: { current: Loaded } = { current: { ok: true, value: [] } };
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/company-pages-api.js', () => ({
  loadCompanyPages: () => Promise.resolve(loaded.current),
}));
vi.mock('./actions.js', () => ({ addCompanyPageAction: () => undefined }));

const { default: CompaniesPage } = await import('./page.js');
const html = async (params: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await CompaniesPage({ searchParams: Promise.resolve(params) }));

const request = (over: Partial<CompanyPageRequest>): CompanyPageRequest => ({
  id: '0190a000-0000-7000-8000-000000000001',
  company: 'Acme',
  url: 'https://acme.example/careers',
  state: 'pending',
  reason: null,
  createdAt: '2026-12-26T10:00:00.000Z',
  decidedAt: null,
  ...over,
});

describe('Add a company page (T-951)', () => {
  it('asks for a name and an address, and says nothing is added yet', async () => {
    loaded.current = { ok: true, value: [] };
    const page = await html();
    expect(page).toContain('Company name');
    expect(page).toContain('type="url"');
    expect(page).toContain('No companies added yet');
    expect(page).not.toContain('role="alert"');
  });

  it('lists each request with its status', async () => {
    loaded.current = {
      ok: true,
      value: [
        request({}),
        request({
          id: '0190a000-0000-7000-8000-000000000002',
          company: 'Nope',
          state: 'rejected',
          reason: 'no_jobs',
          decidedAt: '2026-12-26T10:05:00.000Z',
        }),
      ],
    };
    const page = await html();
    expect(page).toContain('Acme');
    expect(page).toContain('Nope');
    expect(page).not.toContain('No companies added yet');
  });

  it('tells the user what happened to the last request', async () => {
    loaded.current = { ok: true, value: [] };
    expect(await html({ notice: 'added' })).toContain('We are checking the page');
    expect(await html({ notice: 'refused' })).toContain('That page was not added');
    expect(await html({ notice: 'refused', reason: 'aggregator' })).toContain(
      'LinkedIn, Indeed and Glassdoor are not added.',
    );
    expect(await html({ notice: 'refused', reason: 'constructor' })).toContain(
      '>That page was not added.</p>',
    );
    expect(await html({ error: 'rate_limited' })).toContain('role="alert"');
    expect(await html({ error: 'something_unknown' })).toContain('not available right now');
  });

  it('says so when the list cannot be loaded', async () => {
    loaded.current = { ok: false, reason: 'unavailable' };
    expect(await html()).toContain('Could not load your companies');
  });
});
