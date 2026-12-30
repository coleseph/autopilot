import { companyPagesCreate } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { API_FAILURES, form, redirectOf, useWebHarness } from './harness.js';

// The Next modules resolve from apps/web, so the mocks name them by that path.
const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const actions = await import('../../apps/web/src/app/(app)/jobs/companies/actions.js');
const api = useWebHarness();

describe('add a company page action (T-951)', () => {
  it('sends the company and the address to the API and comes back to the list', async () => {
    const to = await redirectOf(() =>
      actions.addCompanyPageAction(
        form({ company: ' Acme ', url: ' https://acme.example/careers ' }),
      ),
    );
    expect(to).toBe('/jobs/companies?notice=added');
    expect(api.current().called(companyPagesCreate)).toBe(true);
  });

  it('refuses an empty or oversized form before any call', async () => {
    for (const fields of [
      { company: '', url: 'https://acme.example' },
      { company: 'Acme', url: '' },
      { company: 'A'.repeat(201), url: 'https://acme.example' },
      { company: 'Acme', url: `https://acme.example/${'a'.repeat(2000)}` },
    ]) {
      expect(await redirectOf(() => actions.addCompanyPageAction(form(fields)))).toBe(
        '/jobs/companies?error=invalid',
      );
    }
    expect(api.current().called(companyPagesCreate)).toBe(false);
  });

  it.each(API_FAILURES)('an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: companyPagesCreate, code });
    expect(
      await redirectOf(() =>
        actions.addCompanyPageAction(
          form({ company: 'Acme', url: 'https://acme.example/careers' }),
        ),
      ),
    ).toBe(`/jobs/companies?error=${reason}`);
  });
});

describe('an address the API refuses at once (T-951)', () => {
  const refusing = useWebHarness({
    companyPages: {
      list: () => Promise.resolve({ requests: [] }),
      create: () =>
        Promise.resolve({
          id: '0190a000-0000-7000-8000-000000000001',
          company: 'Acme',
          url: '',
          state: 'rejected',
          reason: 'aggregator',
          createdAt: '2026-12-26T10:00:00.000Z',
          decidedAt: '2026-12-26T10:00:00.000Z',
        }),
    },
  });

  it('comes back with the closed reason code, which the page turns into words', async () => {
    expect(
      await redirectOf(() =>
        actions.addCompanyPageAction(
          form({ company: 'Acme', url: 'https://www.linkedin.com/company/acme' }),
        ),
      ),
    ).toBe('/jobs/companies?notice=refused&reason=aggregator');
    expect(refusing.current().called(companyPagesCreate)).toBe(true);
  });
});
