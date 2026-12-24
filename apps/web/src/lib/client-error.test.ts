import { describe, expect, it } from 'vitest';
import { createWindow, parseClientError, routeOfPath } from './client-error.js';
import { timeApiCalls } from './web-observability.js';

describe('client error beacon (T-817)', () => {
  it('T-817 AC 1: keeps the error class and the route, and drops the query, the fragment and ids', () => {
    expect(
      parseClientError(
        JSON.stringify({
          errorClass: 'TypeError',
          route: '/review/11111111-1111-4111-8111-111111111111?token=sk-ant-SECRET#frag',
        }),
      ),
    ).toEqual({ errorClass: 'TypeError', route: '/review/:id' });
    expect(routeOfPath('/interviews/42/prep')).toBe('/interviews/:id/prep');
    expect(routeOfPath('/a/b/c/d/e/f/g/h')).toBe('/a/b/c/d/e/f');
  });

  it('refuses a body with any other field, a message-like class, junk or too much text', () => {
    const base = { errorClass: 'Error', route: '/x' };
    expect(
      parseClientError(JSON.stringify({ ...base, message: 'jane@example.com' })),
    ).toBeUndefined();
    expect(
      parseClientError(JSON.stringify({ ...base, errorClass: 'Error: jane@example.com' })),
    ).toBeUndefined();
    expect(parseClientError('not json')).toBeUndefined();
    expect(
      parseClientError(JSON.stringify({ ...base, route: '/'.padEnd(600, 'a') })),
    ).toBeUndefined();
  });

  it('allows a fixed number per minute, then none until the next window', () => {
    let t = 1_000_000;
    const allow = createWindow(3, () => t);
    expect([allow(), allow(), allow(), allow()]).toEqual([true, true, true, false]);
    t += 60_000;
    expect(allow()).toBe(true);
  });
});

describe('API call durations (T-817)', () => {
  it('records how each call to the API ended, and leaves other hosts alone', async () => {
    const seen: [number, string][] = [];
    let clock = 0;
    const responses = [200, 404, 503];
    const inner = ((input: RequestInfo | URL) => {
      clock += 10;
      if (typeof input === 'string' && input.includes('boom'))
        return Promise.reject(new Error('down'));
      return Promise.resolve(new Response(null, { status: responses.shift() ?? 200 }));
    }) as typeof fetch;
    const timed = timeApiCalls(
      inner,
      'http://api.internal:3001',
      (ms, o) => seen.push([ms, o]),
      () => clock,
    );
    await timed('http://api.internal:3001/v1/a');
    await timed('http://api.internal:3001/v1/b');
    await timed('http://api.internal:3001/v1/c');
    await expect(timed('http://api.internal:3001/boom')).rejects.toThrow('down');
    await timed('https://elsewhere.example/x');
    expect(seen.map(([, o]) => o)).toEqual(['ok', 'client_error', 'server_error', 'failed']);
    expect(seen.every(([ms]) => ms === 10)).toBe(true);
  });
});
