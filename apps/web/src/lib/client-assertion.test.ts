/** T-802 web side: sign the visitor, never forward what the browser typed. */
import { createHmac } from 'node:crypto';
import {
  CLIENT_ASSERTION_FORMAT,
  clientAssertionInput,
  ClientAssertionPayload,
  authCallback,
} from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { completeSignIn } from './auth-flow.js';
import {
  parseAssertionKeys,
  signClientAssertion,
  signerFor,
  visitorAddress,
} from './client-assertion.js';

const KEY = Buffer.alloc(32, 9);
const ENV = { CLIENT_ASSERTION_KEYS: `3:${KEY.toString('base64')}` };
const h = (o: Record<string, string>) => new Headers(o);

function decode(value: string) {
  const m = CLIENT_ASSERTION_FORMAT.exec(value);
  const [, body, mac] = m ?? [];
  if (!body || !mac) throw new Error('format');
  const expected = createHmac('sha256', KEY).update(clientAssertionInput(body)).digest('base64url');
  return {
    macOk: mac === expected,
    payload: ClientAssertionPayload.parse(JSON.parse(Buffer.from(body, 'base64url').toString())),
  };
}

describe('visitorAddress', () => {
  it('takes the entry the load balancer appended, never one the client typed', () => {
    expect(visitorAddress(h({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9' }))).toBe('203.0.113.9');
    expect(visitorAddress(h({ 'x-forwarded-for': '1.2.3.4, 203.0.113.9, 10.0.0.2' }), 2)).toBe(
      '203.0.113.9',
    );
    expect(visitorAddress(h({ 'x-forwarded-for': '2001:db8::1' }))).toBe('2001:db8::1');
  });
  it('is null for anything that is not an address', () => {
    for (const bad of ['', 'not-an-ip', '1.1.1.1, <script>', '999.1.1.1'])
      expect(visitorAddress(h({ 'x-forwarded-for': bad }))).toBeNull();
    expect(visitorAddress(h({}))).toBeNull();
  });
});

describe('signing', () => {
  it('signs address, user agent, method and path with the first key', () => {
    const sign = signerFor(h({ 'x-forwarded-for': '203.0.113.9', 'user-agent': 'UA/1' }), ENV);
    const { macOk, payload } = decode(sign('GET', '/v1/auth/callback')['x-ap-client'] ?? '');
    expect(macOk).toBe(true);
    expect(payload).toMatchObject({
      kid: 3,
      ip: '203.0.113.9',
      ua: 'UA/1',
      m: 'GET',
      p: '/v1/auth/callback',
    });
  });
  it('adds nothing when no key is configured or the key is malformed', () => {
    expect(signerFor(h({}), {})('GET', '/x')).toEqual({});
    expect(signerFor(h({}), { CLIENT_ASSERTION_KEYS: '1:c2hvcnQ=' })('GET', '/x')).toEqual({});
    expect(parseAssertionKeys('1:c2hvcnQ=,x:y')).toEqual([]);
  });
  it('truncates the user agent to 512 bytes', () => {
    const v = signClientAssertion({
      keys: parseAssertionKeys(ENV.CLIENT_ASSERTION_KEYS),
      ip: null,
      ua: 'a'.repeat(2000),
      method: 'GET',
      path: '/x',
    });
    expect(decode(v ?? '').payload.ua).toHaveLength(512);
  });
});

describe('a browser-supplied X-AP-Client is never forwarded', () => {
  it('the callback call carries only our own assertion, not the browser one', async () => {
    const seen: Headers[] = [];
    const f = (_u: unknown, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return Promise.resolve(
        new Response(JSON.stringify({ status: 'signed_in' }), { status: 200 }),
      );
    };
    const prev = process.env.CLIENT_ASSERTION_KEYS;
    process.env.CLIENT_ASSERTION_KEYS = ENV.CLIENT_ASSERTION_KEYS;
    try {
      await completeSignIn(
        new Request('https://app.example.com/auth/callback?code=c&state=s', {
          headers: {
            'x-ap-client': 'v1.forged.forged',
            'x-forwarded-for': '203.0.113.9',
            cookie: '__Host-ap_state=1',
          },
        }),
        { apiOrigin: 'http://api.internal:3001', fetch: f },
      );
    } finally {
      if (prev === undefined) delete process.env.CLIENT_ASSERTION_KEYS;
      else process.env.CLIENT_ASSERTION_KEYS = prev;
    }
    const value = seen[0]?.get('x-ap-client') ?? '';
    expect(value).not.toContain('forged');
    expect(decode(value).payload).toMatchObject({ ip: '203.0.113.9', p: authCallback.path });
    expect(seen[0]?.get('x-forwarded-for')).toBeNull();
  });
});
