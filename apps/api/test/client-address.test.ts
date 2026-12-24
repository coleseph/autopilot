/**
 * T-802 §6, written before the code: the API takes the visitor's address and user agent only from the web
 * task's signed assertion; every forged, stale, replayed or malformed header leaves the request attributed
 * to the address the load balancer saw. The spoofing cases (AC 4), the limit and lockout buckets (AC 2, 3).
 */
import { createHmac } from 'node:crypto';
import {
  CLIENT_ASSERTION_HEADER,
  clientAssertionInput,
  type ClientAssertionPayload,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { verifyAssertion } from '../src/routing/client';
import { testApp, testConfig, warnings } from './helpers';

const KEY = Buffer.alloc(32, 7);
const KEY2 = Buffer.alloc(32, 9);
const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const KEYS = `1:${KEY.toString('base64')},2:${KEY2.toString('base64')}`;
const ALB = '203.0.113.5';

function assertion(
  over: Partial<ClientAssertionPayload> = {},
  opts: { key?: Buffer; now?: number } = {},
): string {
  const payload: ClientAssertionPayload = {
    kid: 1,
    ip: '198.51.100.20',
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
    ts: Math.floor((opts.now ?? Date.now()) / 1000),
    m: 'GET',
    p: '/v1/auth/ping',
    ...over,
  };
  const body = b64(JSON.stringify(payload));
  const mac = createHmac('sha256', opts.key ?? KEY)
    .update(clientAssertionInput(body))
    .digest();
  return `v1.${body}.${b64(mac)}`;
}

async function app(extra: Record<string, string> = {}) {
  return testApp({
    config: testConfig({ TRUST_PROXY_HOPS: '1', CLIENT_ASSERTION_KEYS: KEYS, ...extra }),
  });
}
const ping = (a: Awaited<ReturnType<typeof app>>, headers: Record<string, string | string[]>) =>
  a.inject({ url: '/v1/auth/ping', remoteAddress: '10.0.0.1', headers });
const ipOf = async (
  a: Awaited<ReturnType<typeof app>>,
  headers: Record<string, string | string[]>,
) => (await ping(a, headers)).json<{ ip: string }>().ip;

describe('T-802 the visitor address comes only from the web assertion', () => {
  it('takes the asserted address, and the proxy path still takes the last forwarded entry', async () => {
    const a = await app();
    expect(await ipOf(a, { 'x-forwarded-for': ALB, [CLIENT_ASSERTION_HEADER]: assertion() })).toBe(
      '198.51.100.20',
    );
    // No assertion: the ALB path, where a forged first hop is ignored (AC 4).
    expect(await ipOf(a, { 'x-forwarded-for': `1.2.3.4, ${ALB}` })).toBe(ALB);
  });

  it('ignores a forged or invalid assertion and attributes the caller to the address the proxy saw', async () => {
    const a = await app();
    // The clock stands still on a whole second. On a moving clock the "31 s in the future" case
    // was accepted about once in 15 runs: `ts` is whole seconds, so flooring now + 31 s drops up to
    // 999 ms, and the time the earlier cases took came off the remaining margin, leaving it inside
    // the 30 s window (CI unit job on #550, 2026-12-24).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-24T12:00:00.000Z'));
    try {
      await forgedCases(a);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the clock on each request, so a pinned test clock is the clock that judges (T-802)', async () => {
    // registerClientResolution once captured the real Date.now at load, so the pinned clock above
    // only moved the assertions: when real time sat within 30 s of the pin, "stale by 31 s" passed
    // (#565, 2026-12-24 12:00Z). Pin far from today: an assertion made at the pinned time must pass.
    const a = await app();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-06-01T00:00:00.000Z'));
    try {
      const header = assertion();
      expect(await ipOf(a, { 'x-forwarded-for': ALB, [CLIENT_ASSERTION_HEADER]: header })).toBe(
        '198.51.100.20',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  async function forgedCases(a: Awaited<ReturnType<typeof app>>): Promise<void> {
    const now = Date.now();
    const cases: Record<string, string> = {
      'bad mac': assertion({}, { key: Buffer.alloc(32, 1) }),
      'unknown kid': assertion({ kid: 9 }),
      'stale by 31 s': assertion({}, { now: now - 31_000 }),
      '31 s in the future': assertion({}, { now: now + 31_000 }),
      'replayed on another route': assertion({ p: '/v1/auth/callback' }),
      'replayed with another method': assertion({ m: 'POST' }),
      'not the format': 'v2.abc.def',
      empty: '',
    };
    const tampered = assertion();
    const [v, body, mac] = tampered.split('.') as [string, string, string];
    const altered = JSON.parse(Buffer.from(body, 'base64url').toString()) as ClientAssertionPayload;
    altered.ip = '192.0.2.99';
    cases['payload altered after signing'] = `${v}.${b64(JSON.stringify(altered))}.${mac}`;
    for (const [name, header] of Object.entries(cases))
      expect(
        await ipOf(a, { 'x-forwarded-for': ALB, [CLIENT_ASSERTION_HEADER]: header }),
        name,
      ).toBe(ALB);
  }

  it('ignores two assertion headers and an oversized one', async () => {
    const a = await app();
    expect(
      await ipOf(a, {
        'x-forwarded-for': ALB,
        [CLIENT_ASSERTION_HEADER]: [assertion(), assertion()],
      }),
    ).toBe(ALB);
    expect(
      await ipOf(a, {
        'x-forwarded-for': ALB,
        [CLIENT_ASSERTION_HEADER]: assertion({ ua: 'x'.repeat(512) }) + 'A'.repeat(2100),
      }),
    ).toBe(ALB);
  });

  it('accepts either key during a rotation, and refuses everything when no key is configured', async () => {
    const a = await app();
    expect(await ipOf(a, { [CLIENT_ASSERTION_HEADER]: assertion({ kid: 2 }, { key: KEY2 }) })).toBe(
      '198.51.100.20',
    );
    const none = await testApp({ config: testConfig({ TRUST_PROXY_HOPS: '1' }) });
    expect(
      await ipOf(none, { 'x-forwarded-for': ALB, [CLIENT_ASSERTION_HEADER]: assertion() }),
    ).toBe(ALB);
  });

  it('normalises the asserted address and treats an unusable one as no address', async () => {
    const a = await app();
    expect(
      await ipOf(a, { [CLIENT_ASSERTION_HEADER]: assertion({ ip: '::ffff:198.51.100.20' }) }),
    ).toBe('198.51.100.20');
    expect(await ipOf(a, { [CLIENT_ASSERTION_HEADER]: assertion({ ip: null }) })).toBe('');
    expect(await ipOf(a, { [CLIENT_ASSERTION_HEADER]: assertion({ ip: 'not an address' }) })).toBe(
      '',
    );
  });

  it('logs a rejected assertion by reason only, never the asserted address or the header', async () => {
    const a = await app();
    warnings.length = 0;
    await ping(a, { [CLIENT_ASSERTION_HEADER]: assertion({ kid: 9, ip: '192.0.2.77' }) });
    const entry = warnings.find((w) => w['code'] === 'client_assertion_rejected');
    expect(entry).toMatchObject({ reason: 'unknown_kid' });
    const text = JSON.stringify(warnings);
    expect(text).not.toContain('192.0.2.77');
    expect(text).not.toContain('v1.');
  });

  it('rate-limits per asserted visitor, not per web task: one address is limited, another is not', async () => {
    const a = await app();
    const from = (ip: string) => ping(a, { [CLIENT_ASSERTION_HEADER]: assertion({ ip }) });
    for (let i = 0; i < 300; i++) expect((await from('198.51.100.1')).statusCode).toBe(200);
    expect((await from('198.51.100.1')).statusCode).toBe(429);
    expect((await from('198.51.100.2')).statusCode).toBe(200);
  }, 60_000);

  it('shares one limit across an IPv6 /64 but not across two /64s', async () => {
    const a = await app();
    const from = (ip: string) => ping(a, { [CLIENT_ASSERTION_HEADER]: assertion({ ip }) });
    for (let i = 0; i < 300; i++) await from(`2001:db8:1:2:${i.toString(16)}::1`);
    expect((await from('2001:db8:1:2:ffff::9')).statusCode).toBe(429);
    expect((await from('2001:db8:1:3::1')).statusCode).toBe(200);
  }, 60_000);

  it('cuts an oversized user agent on a character boundary', () => {
    const key = { version: 1, key: Buffer.alloc(32, 1) };
    const ua = `${'a'.repeat(511)}é`; // the two-byte character straddles byte 512
    const v = verifyAssertion(
      assertion({ ua }, { key: key.key }),
      [key],
      { method: 'GET', url: '/v1/auth/ping' },
      Date.now(),
    );
    expect(v.ok && v.client.ua).toBe('a'.repeat(511));
  });
});
