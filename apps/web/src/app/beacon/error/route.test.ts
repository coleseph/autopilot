import { beforeEach, describe, expect, it, vi } from 'vitest';

const logClientError = vi.fn();
vi.mock('../../../lib/web-observability.js', () => ({ logClientError }));

const { POST } = await import('./route.js');

function beacon(body: string, headers: Record<string, string> = {}): Request {
  return new Request('http://web.test/beacon/error', {
    method: 'POST',
    body,
    headers: { origin: 'http://web.test', host: 'web.test', ...headers },
  });
}

beforeEach(() => {
  logClientError.mockClear();
});

describe('client error beacon route (T-817)', () => {
  it('logs a good same-origin report and answers 204', async () => {
    const res = await POST(beacon(JSON.stringify({ errorClass: 'TypeError', route: '/jobs/12' })));
    expect(res.status).toBe(204);
    expect(logClientError).toHaveBeenCalledWith({ errorClass: 'TypeError', route: '/jobs/:id' });
  });

  it('refuses a cross-origin or originless request', async () => {
    const res = await POST(beacon('{}', { origin: 'http://evil.test' }));
    expect(res.status).toBe(403);
    expect(logClientError).not.toHaveBeenCalled();
  });

  it('refuses a body over 512 bytes with 413', async () => {
    const res = await POST(beacon('x', { 'content-length': '513' }));
    expect(res.status).toBe(413);
  });

  it('answers 400 to a body that is not a report', async () => {
    const res = await POST(beacon('{"errorClass":"X","route":"/a","extra":1}'));
    expect(res.status).toBe(400);
    expect(logClientError).not.toHaveBeenCalled();
  });

  it('drops a report from /m/* with 204 and no line', async () => {
    const res = await POST(beacon(JSON.stringify({ errorClass: 'Error', route: '/m/callback' })));
    expect(res.status).toBe(204);
    expect(logClientError).not.toHaveBeenCalled();
  });
});
