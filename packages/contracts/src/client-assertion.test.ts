/** T-802: the pure wire format of the client assertion; every refusal branch of the schema and the format. */
import { describe, expect, it } from 'vitest';
import {
  CLIENT_ASSERTION_FORMAT,
  CLIENT_ASSERTION_MAX_AGE_SECONDS,
  CLIENT_ASSERTION_MAX_HEADER_BYTES,
  CLIENT_ASSERTION_MAX_UA_BYTES,
  CLIENT_ASSERTION_REJECT_REASONS,
  ClientAssertionPayload,
  clientAssertionInput,
} from './client-assertion';

const good = { kid: 1, ip: '203.0.113.9', ua: 'UA/1', ts: 1_800_000_000, m: 'GET', p: '/v1/x' };
const MAC = 'A'.repeat(43);
const body = (n: number): string => 'a'.repeat(n);

describe('clientAssertionInput', () => {
  it('prefixes a fixed context line so the MAC cannot be reused for another purpose', () => {
    expect(clientAssertionInput('abc')).toBe('autopilot/client-assertion/v1\nabc');
  });
});

describe('ClientAssertionPayload', () => {
  it('accepts a complete payload, with or without an address', () => {
    expect(ClientAssertionPayload.safeParse(good).success).toBe(true);
    expect(ClientAssertionPayload.safeParse({ ...good, ip: null }).success).toBe(true);
  });

  it.each([
    ['a negative key id', { kid: -1 }],
    ['a five-digit key id', { kid: 10_000 }],
    ['a fractional key id', { kid: 1.5 }],
    ['a string key id', { kid: '1' }],
    ['an address over 45 characters', { ip: 'a'.repeat(46) }],
    ['a missing address (not null)', { ip: undefined }],
    ['a user agent over the byte cap', { ua: 'a'.repeat(CLIENT_ASSERTION_MAX_UA_BYTES + 1) }],
    ['a fractional timestamp', { ts: 1.5 }],
    ['a string timestamp', { ts: '1800000000' }],
    ['an empty method', { m: '' }],
    ['a method over 10 characters', { m: 'A'.repeat(11) }],
    ['an empty path', { p: '' }],
    ['a path over 512 characters', { p: `/${'a'.repeat(512)}` }],
  ])('refuses %s', (_name, over) => {
    expect(ClientAssertionPayload.safeParse({ ...good, ...over }).success).toBe(false);
  });

  it('refuses a missing field and an unrelated value', () => {
    const { ts: _ts, ...noTs } = good; // eslint-disable-line @typescript-eslint/no-unused-vars
    expect(ClientAssertionPayload.safeParse(noTs).success).toBe(false);
    expect(ClientAssertionPayload.safeParse('x').success).toBe(false);
    expect(ClientAssertionPayload.safeParse(null).success).toBe(false);
  });
});

describe('CLIENT_ASSERTION_FORMAT', () => {
  it('matches v1.<payload>.<43-character mac> and captures both parts', () => {
    const m = CLIENT_ASSERTION_FORMAT.exec(`v1.${body(10)}.${MAC}`);
    expect(m?.[1]).toBe(body(10));
    expect(m?.[2]).toBe(MAC);
  });

  it.each([
    ['another version', `v2.${body(10)}.${MAC}`],
    ['no version', `${body(10)}.${MAC}`],
    ['an empty payload', `v1..${MAC}`],
    ['an oversized payload', `v1.${body(1401)}.${MAC}`],
    ['a short mac', `v1.${body(10)}.${'A'.repeat(42)}`],
    ['a long mac', `v1.${body(10)}.${'A'.repeat(44)}`],
    ['padding characters', `v1.${body(10)}=.${MAC}`],
    ['standard base64 characters', `v1.${body(9)}+.${MAC}`],
    ['trailing text', `v1.${body(10)}.${MAC}x`],
    ['leading text', `x v1.${body(10)}.${MAC}`],
    ['a newline', `v1.${body(10)}.${MAC}\n`],
    ['an extra part', `v1.${body(10)}.${MAC}.${MAC}`],
    ['an empty value', ''],
  ])('refuses %s', (_name, value) => {
    expect(CLIENT_ASSERTION_FORMAT.test(value)).toBe(false);
  });

  it('a value that fits the format fits the header cap', () => {
    // 3 + 1400 + 1 + 43 = 1447 bytes, below the 2048-byte header limit the API enforces first.
    expect(3 + 1400 + 1 + 43).toBeLessThan(CLIENT_ASSERTION_MAX_HEADER_BYTES);
  });
});

describe('constants', () => {
  it('keeps the window at 30 seconds and lists every reject reason once', () => {
    expect(CLIENT_ASSERTION_MAX_AGE_SECONDS).toBe(30);
    expect(new Set(CLIENT_ASSERTION_REJECT_REASONS).size).toBe(
      CLIENT_ASSERTION_REJECT_REASONS.length,
    );
    expect([...CLIENT_ASSERTION_REJECT_REASONS]).toEqual([
      'no_keys',
      'duplicate',
      'oversized',
      'format',
      'payload',
      'unknown_kid',
      'bad_mac',
      'stale',
      'wrong_route',
    ]);
  });
});
