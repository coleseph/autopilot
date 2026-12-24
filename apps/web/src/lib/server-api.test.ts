/** T-805: `serverDeps()` hands the render's trace id (set by the proxy) to every API call. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RENDER_TRACE_HEADER } from './render-trace.js';

const state = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({
  cookies: () => Promise.resolve({ getAll: () => [{ name: '__Host-ap_session', value: 'a b' }] }),
  headers: () => Promise.resolve(state.headers),
}));

import { serverDeps } from './server-api.js';

describe('serverDeps render trace (T-805)', () => {
  beforeEach(() => {
    state.headers = new Headers();
  });

  it('carries the render trace id from the proxy header', async () => {
    state.headers = new Headers({ [RENDER_TRACE_HEADER]: 'ab'.repeat(16) });
    const deps = await serverDeps();
    expect(deps.traceId?.()).toBe('ab'.repeat(16));
    expect(deps.cookieHeader).toBe('__Host-ap_session=a%20b');
  });

  it('has no trace id when the header is missing or malformed, so the call mints its own', async () => {
    expect((await serverDeps()).traceId).toBeUndefined();
    state.headers = new Headers({ [RENDER_TRACE_HEADER]: 'nope' });
    expect((await serverDeps()).traceId).toBeUndefined();
  });
});
