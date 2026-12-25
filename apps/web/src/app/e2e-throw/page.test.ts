import { afterEach, describe, expect, it, vi } from 'vitest';

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const fetchSession = vi.fn(() => Promise.resolve({}));
vi.mock('next/navigation', () => ({ notFound }));
vi.mock('../../lib/api-session.js', () => ({ fetchSession }));
vi.mock('../../lib/server-api.js', () => ({
  serverDeps: () => Promise.resolve({ apiOrigin: 'http://api.test', cookieHeader: '' }),
}));

const KEEP = { ...process.env };
afterEach(() => {
  process.env = { ...KEEP };
  vi.clearAllMocks();
});

describe('e2e-throw page (T-817)', () => {
  it('answers 404 outside a test build', async () => {
    delete process.env.AUTOPILOT_E2E_BUILD;
    const { default: Page } = await import('./page.js');
    await expect(Page()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(fetchSession).not.toHaveBeenCalled();
  });

  it('calls the API once and then throws the planted failure in a test build', async () => {
    process.env.AUTOPILOT_E2E_BUILD = '1';
    const { default: Page } = await import('./page.js');
    await expect(Page()).rejects.toThrow(/planted failure/);
    expect(fetchSession).toHaveBeenCalledTimes(1);
  });
});
