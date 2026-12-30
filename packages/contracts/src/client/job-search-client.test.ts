import { describe, expect, it } from 'vitest';
import { createClient } from './index.js';

describe('job search client (T-961)', () => {
  it('sends the filters as a query string to the search, counts and role routes', async () => {
    const seen: string[] = [];
    const fetchFake = ((url: string) => {
      seen.push(new URL(url).pathname + new URL(url).search);
      return Promise.resolve(
        new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
      );
    }) as unknown as typeof fetch;
    const client = createClient({ baseUrl: 'http://api.test', fetch: fetchFake });
    await client.jobs.search({ query: { q: 'welder', limit: 5 } });
    await client.jobs.searchCounts({ query: { q: 'welder' } });
    await client.roles.get({ params: { roleId: '0190a8f2-0000-7000-8000-000000000001' } });
    expect(seen[0]).toBe('/v1/jobs/search?q=welder&limit=5');
    expect(seen[1]).toBe('/v1/jobs/search/counts?q=welder');
    expect(seen[2]).toBe('/v1/roles/0190a8f2-0000-7000-8000-000000000001');
  });
});
