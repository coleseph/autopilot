import { afterEach, describe, expect, it, vi } from 'vitest';

const startWebObservability = vi.fn();
const logRequestError = vi.fn();
vi.mock('./lib/web-observability.js', () => ({ startWebObservability, logRequestError }));

const KEEP = { ...process.env };
afterEach(() => {
  process.env = { ...KEEP };
  vi.clearAllMocks();
  vi.resetModules();
});

const REQUEST = { path: '/x', method: 'GET', headers: {} };
const CONTEXT = { routePath: '/x', routeType: 'render' };

describe('instrumentation (T-817)', () => {
  it('starts the web observability only in the node runtime', async () => {
    const { register } = await import('./instrumentation.js');
    process.env = { ...KEEP, NEXT_RUNTIME: 'edge', AUTOPILOT_ENV: 'local' };
    delete process.env.AUTOPILOT_E2E_BUILD;
    await register();
    expect(startWebObservability).not.toHaveBeenCalled();
    process.env.NEXT_RUNTIME = 'nodejs';
    await register();
    expect(startWebObservability).toHaveBeenCalledTimes(1);
  });

  it('logs request errors in the node runtime and ignores them on the edge', async () => {
    const { onRequestError } = await import('./instrumentation.js');
    const err = new Error('boom');
    process.env.NEXT_RUNTIME = 'edge';
    await onRequestError(err, REQUEST, CONTEXT);
    expect(logRequestError).not.toHaveBeenCalled();
    process.env.NEXT_RUNTIME = 'nodejs';
    await onRequestError(err, REQUEST, CONTEXT);
    expect(logRequestError).toHaveBeenCalledWith(err, REQUEST, CONTEXT);
  });
});
