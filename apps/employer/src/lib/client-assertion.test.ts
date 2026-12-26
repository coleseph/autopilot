import { createHmac } from 'node:crypto';
import { employerMe } from '@autopilot/contracts/employer';
import { describe, expect, it, vi } from 'vitest';
import { call } from './api.js';
import { assertionBootProblem } from './client-assertion-keys.js';
import { assertionHeader, visitorAddress } from './client-assertion.js';

/**
 * T-965 part 5 (T-802): the employer web signs the visitor's address with the employer key, in the
 * format the API verifies (`v1.<payload>.<mac>` over the shared context line).
 */
const KEY = Buffer.alloc(32, 'e');
const ENV = { EMPLOYER_CLIENT_ASSERTION_KEYS: `7:${KEY.toString('base64')}` };
const visitor = { forwardedFor: '198.51.100.1, 203.0.113.7', userAgent: 'Mozilla/5.0' };

function open(value: string): Record<string, unknown> {
  const m = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/u.exec(value);
  if (m === null) throw new Error('format');
  const [, body = '', mac = ''] = m;
  const expected = createHmac('sha256', KEY)
    .update(`autopilot/client-assertion/v1\n${body}`)
    .digest('base64url');
  expect(mac).toBe(expected);
  return JSON.parse(Buffer.from(body, 'base64url').toString()) as Record<string, unknown>;
}

describe('employer visitor address (T-965 part 5)', () => {
  it('signs the load balancer entry, the agent, the method and the path with the employer key', () => {
    const h = assertionHeader(visitor, 'GET', '/v1/employer/me', ENV, 1_800_000_000_000);
    expect(open(h['x-ap-client'] ?? '')).toEqual({
      kid: 7,
      ip: '203.0.113.7',
      ua: 'Mozilla/5.0',
      ts: 1_800_000_000,
      m: 'GET',
      p: '/v1/employer/me',
    });
  });

  it('adds nothing without a key, and takes no address a browser typed', () => {
    expect(assertionHeader(visitor, 'GET', '/v1/employer/me', {})).toEqual({});
    expect(visitorAddress('not-an-ip')).toBeNull();
    expect(visitorAddress('203.0.113.7, 198.51.100.1', 2)).toBe('203.0.113.7');
  });

  it('sends its own assertion on every call, never an inbound one', async () => {
    vi.stubEnv('EMPLOYER_CLIENT_ASSERTION_KEYS', ENV.EMPLOYER_CLIENT_ASSERTION_KEYS);
    const f = vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(new Response('{}', { status: 500 })),
    );
    await call(
      employerMe,
      {},
      {
        origin: 'http://employer-api.internal:3001',
        cookieHeader: 'x-ap-client=forged',
        visitor,
        fetch: f as unknown as typeof fetch,
      },
    );
    vi.unstubAllEnvs();
    const headers = f.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(open(headers['x-ap-client'] ?? '')['ip']).toBe('203.0.113.7');
    expect(headers['cookie']).toBe('');
  });

  it('refuses to boot a deployed process without a usable key', () => {
    expect(assertionBootProblem({})).toBeNull();
    expect(assertionBootProblem({ EMPLOYER_DEPLOYED: '1' })).toMatch(
      /EMPLOYER_CLIENT_ASSERTION_KEYS/,
    );
    expect(
      assertionBootProblem({ EMPLOYER_DEPLOYED: '1', EMPLOYER_CLIENT_ASSERTION_KEYS: '1:short' }),
    ).not.toBeNull();
    expect(assertionBootProblem({ EMPLOYER_DEPLOYED: '1', ...ENV })).toBeNull();
  });
});
