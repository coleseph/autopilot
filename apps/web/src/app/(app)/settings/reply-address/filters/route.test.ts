import { beforeEach, describe, expect, it, vi } from 'vitest';

let result: unknown;
vi.mock('../../../../../lib/session.js', () => ({ requireSession: () => Promise.resolve() }));
vi.mock('../../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../../lib/job-mail-api.js', () => ({
  loadFilterFile: () => Promise.resolve(result),
}));
const { GET } = await import('./route.js');

describe('the filter file download (T-1017)', () => {
  beforeEach(() => {
    result = { ok: true, value: { fileName: 'mailFilters.xml', xml: '<feed/>' } };
  });

  it('sends the file as a download that no cache keeps', async () => {
    const res = await GET();
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="mailFilters.xml"');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).toBe('<feed/>');
  });

  it('answers 503 when the API is away', async () => {
    result = { ok: false, reason: 'unavailable' };
    expect((await GET()).status).toBe(503);
  });
});
