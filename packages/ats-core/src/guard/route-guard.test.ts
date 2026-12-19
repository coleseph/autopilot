import { describe, expect, it, vi } from 'vitest';
import {
  installRouteGuard,
  isAllowedBrowserTarget,
  type GuardedRoute,
  type Routable,
} from './route-guard.js';

function fakeContext() {
  let handler: ((route: GuardedRoute) => Promise<void>) | undefined;
  const ctx: Routable & { pattern?: string } = {
    route: (pattern, h) => {
      ctx.pattern = pattern;
      handler = h;
      return Promise.resolve();
    },
  };
  async function visit(url: string) {
    const route = {
      request: () => ({ url: () => url, method: () => 'POST' }),
      abort: vi.fn(() => Promise.resolve()),
      continue: vi.fn(() => Promise.resolve()),
    };
    if (!handler) throw new Error('guard not installed');
    await handler(route);
    return route;
  }
  return { ctx, visit };
}

describe('route guard', () => {
  it.each([
    'http://127.0.0.1:4100/greenhouse/x',
    'http://localhost:3000/',
    'data:text/html,hi',
    'about:blank',
    'blob:http://127.0.0.1/abc',
  ])('allows %s', (u) => {
    expect(isAllowedBrowserTarget(u)).toBe(true);
  });

  it.each([
    'https://boards.greenhouse.io/acme/jobs/1',
    'https://www.google.com/recaptcha/api.js',
    'file:///etc/passwd',
    'ftp://127.0.0.1/',
    'junk',
  ])('blocks %s', (u) => {
    expect(isAllowedBrowserTarget(u)).toBe(false);
  });

  it('intercepts every request, aborts real hosts and logs them', async () => {
    const logger = { warn: vi.fn(), info: vi.fn() };
    const { ctx, visit } = fakeContext();
    await installRouteGuard(ctx, { logger, traceId: 't-9' });
    expect(ctx.pattern).toBe('**/*');

    const blocked = await visit('https://boards.greenhouse.io/acme/jobs/1');
    expect(blocked.abort).toHaveBeenCalledWith('blockedbyclient');
    expect(blocked.continue).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith('route_guard.blocked', {
      traceId: 't-9',
      host: 'boards.greenhouse.io',
      method: 'POST',
    });

    const allowed = await visit('http://127.0.0.1:4100/greenhouse/acme/jobs/1');
    expect(allowed.continue).toHaveBeenCalled();
    expect(allowed.abort).not.toHaveBeenCalled();
  });
});
