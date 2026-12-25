import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COLUMNS, REGISTER_HASH } from './classification.generated.js';
import { col, type ColumnKey } from './fields.js';
import { createLogger } from './logger.js';
import { redactFields, scrubString, unknownKeyCount, S1_TEXT } from './redact.js';
import { captureLogs } from './test-support.js';

const SENTINEL = 'SENTINEL-value-9f3a';
const keys = Object.keys(COLUMNS) as ColumnKey[];

// Built at runtime so no JWT-shaped literal sits in the source for secret scanners.
const FAKE_JWT = [
  'eyJ',
  'hbGciOiJIUzI1NiJ9',
  '.eyJ',
  'zdWIiOiIxMjM0NTY3ODkwIn0',
  '.abcdefghijk',
].join('');

describe('register-driven redaction (TM-OBS-01)', () => {
  it('covers the whole register', () => {
    expect(keys.length).toBeGreaterThan(700);
  });

  it.each(keys)('%s follows the policy', (key) => {
    const { cls, flags } = COLUMNS[key];
    const out = redactFields({ cols: [col(key, SENTINEL)] });
    const json = JSON.stringify(out);
    const dropped = cls === 'S3' || /[EKH]/.test(flags);
    if (dropped) {
      expect(json).not.toContain(key);
      expect(json).not.toContain(SENTINEL);
    } else if (cls === 'S2') {
      expect(json).toContain('[REDACTED:S2]');
      expect(json).not.toContain(SENTINEL);
    } else if (cls === 'S1' && flags.includes('F')) {
      expect(json).toContain(S1_TEXT);
      expect(json).not.toContain(SENTINEL);
    }
  });

  it('never emits a real-looking S3 value through any path (AC 2)', () => {
    const log = captureLogs();
    const logger = createLogger({
      service: 'api',
      env: 'test',
      version: 'x',
      destination: log.stream,
    });
    const dob = '1987-03-14';
    logger.info('profile saved', {
      cols: [col('users.email', 'jane@example.com'), col('answers.enc_value', dob)],
      route: `born ${dob} ssn 123-45-6789`,
    });
    logger.error('failed', {
      err: new Error('bad value 123-45-6789 for jane@example.com', {
        cause: new Error('dob 1987-03-14 SSN 123-45-6789'),
      }),
    });
    const raw = log.raw();
    expect(raw).not.toContain('123-45-6789');
    expect(raw).not.toContain('jane@example.com');
    expect(raw).not.toContain('answers.enc_value');
  });

  it('drops unknown keys and binary values, and counts them', () => {
    const before = unknownKeyCount();
    const out = redactFields({
      nope: 'x',
      userId: 'u1',
      cols: [{ column: 'no.such' as ColumnKey, value: 1 }],
    } as never);
    expect(out).toEqual({ userId: 'u1' });
    expect(unknownKeyCount()).toBe(before + 2);
    expect(redactFields({ route: { a: 1 } as never })).toEqual({ route: '[unsafe-value]' });
  });

  it('generated file matches the register', () => {
    const script = fileURLToPath(
      new URL('../../../tools/observability/gen-classification.mjs', import.meta.url),
    );
    expect(() => execFileSync('node', [script, '--check'], { stdio: 'pipe' })).not.toThrow();
    expect(REGISTER_HASH).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('scrubString', () => {
  it.each([
    ['email', 'contact jane.doe+x@example.co.uk now', 'email'],
    ['phone', 'call (415) 555-0132 today', 'phone'],
    ['ssn', 'id 123-45-6789', 'ssn'],
    ['dob', 'DOB: 1990-02-03', 'dob'],
    ['jwt', `tok ${FAKE_JWT}`, 'jwt'],
    ['bearer', 'Authorization: Bearer abcdef1234567890', 'bearer'],
    ['aws', 'key AKIAIOSFODNN7EXAMPLE', 'aws-key'],
    ['api key', 'sk-ant-api03-abcdefghijkl', 'api-key'],
    ['secret', 'x ' + 'aB3'.repeat(15), 'secret'],
  ])('masks %s', (_n, input, kind) => {
    expect(scrubString(input)).toContain(`[SCRUBBED:${kind}]`);
  });

  it('keeps UUIDs and ISO timestamps', () => {
    const s = 'id 3f2b8a52-9c1e-4d7a-8b3f-1a2b3c4d5e6f at 2026-12-19T01:00:00.000Z';
    expect(scrubString(s)).toBe(s);
  });

  it('truncates long strings', () => {
    expect(scrubString('a '.repeat(3000)).length).toBeLessThan(2100);
  });
});

describe('closed-set cause fields (security events)', () => {
  it('keeps code and reason when both are tokens from the closed sets', () => {
    expect(redactFields({ code: 'pending_deletion', reason: 'no_keys' })).toEqual({
      code: 'pending_deletion',
      reason: 'no_keys',
    });
    expect(redactFields({ code: 'ownership_denied' })).toEqual({ code: 'ownership_denied' });
  });

  it('drops free text, wrong-set tokens and non-strings, and counts each as an unknown key', () => {
    const before = unknownKeyCount();
    const out = redactFields({
      code: 'jane.doe@example.com',
      reason: 'the token for user 42 was bad',
    } as never);
    expect(out).toEqual({});
    expect(redactFields({ code: 'no_keys', reason: 'forbidden' } as never)).toEqual({});
    expect(redactFields({ code: 7, reason: { a: 1 } } as never)).toEqual({});
    expect(unknownKeyCount() - before).toBe(6);
  });

  it('shows both on the log line of a denial', () => {
    const log = captureLogs();
    const logger = createLogger({
      service: 'api',
      env: 'test',
      version: 'x',
      destination: log.stream,
    });
    logger.warn('request denied', {
      event: 'control.bypass_attempt',
      code: 'pending_deletion',
      reason: 'no_keys',
    });
    logger.warn('request denied', {
      event: 'control.bypass_attempt',
      code: 'forbidden',
      reason: 'free text here',
    } as never);
    const [a, b] = log.lines();
    expect(a).toMatchObject({ code: 'pending_deletion', reason: 'no_keys' });
    expect(b).toMatchObject({ code: 'forbidden' });
    expect(b).not.toHaveProperty('reason');
  });
});

describe('stack frames (T-936 D4)', () => {
  it('keeps at most 50 [bundle, line, column] integer triples', () => {
    const frames = [
      [0, 1042, 17],
      [1, 88, 0],
    ] as const;
    expect(redactFields({ frames })).toEqual({
      frames: [
        [0, 1042, 17],
        [1, 88, 0],
      ],
    });
    const fifty = Array.from({ length: 50 }, () => [0, 1, 1] as const);
    expect(redactFields({ frames: fifty })['frames']).toHaveLength(50);
  });

  it('drops the whole list when any frame is not three non-negative integers, or there are too many', () => {
    const before = unknownKeyCount();
    const bad: unknown[] = [
      [[0, 1, 'onPress']],
      [[0, 1]],
      [[0, 1, 2, 3]],
      [[0, -1, 2]],
      [[0, 1.5, 2]],
      [{ b: 0, l: 1, c: 2 }],
      'at onPress (App.tsx:12:3)',
      Array.from({ length: 51 }, () => [0, 1, 1]),
    ];
    for (const frames of bad)
      expect(redactFields({ frames } as unknown as Parameters<typeof redactFields>[0])).toEqual({});
    expect(unknownKeyCount() - before).toBe(bad.length);
  });
});

describe('CSP report fields (T-804 log line)', () => {
  it('keeps a closed directive, a scheme+host or keyword blocked source, and a templated path', () => {
    expect(
      redactFields({
        event: 'csp_violation',
        directive: 'script-src-elem',
        blocked: 'https://evil.example.net',
        path: '/applications/:id/copy',
      } as never),
    ).toEqual({
      event: 'csp_violation',
      directive: 'script-src-elem',
      blocked: 'https://evil.example.net',
      path: '/applications/:id/copy',
    });
    for (const blocked of ['inline', 'eval', 'data', 'blob', 'browser-extension', 'other'])
      expect(redactFields({ blocked } as never)).toEqual({ blocked });
    expect(redactFields({ directive: 'other' } as never)).toEqual({ directive: 'other' });
  });

  it('drops anything outside those shapes and counts it', () => {
    const before = unknownKeyCount();
    const bad = {
      directive: "script-src 'self' 'nonce-abc'",
      blocked: 'https://evil.example.net/x.js?cookie=1',
      path: '/applications/123?token=secret',
    };
    expect(redactFields(bad as never)).toEqual({});
    expect(
      redactFields({ blocked: 'jane@example.com', path: 'no-slash', directive: 7 } as never),
    ).toEqual({});
    expect(
      redactFields({ blocked: 'https://u:p@host.example', path: `/${'a'.repeat(200)}` } as never),
    ).toEqual({});
    expect(unknownKeyCount() - before).toBe(8);
  });

  it('shows the three fields on the real logger line', () => {
    const log = captureLogs();
    const logger = createLogger({
      service: 'api',
      env: 'test',
      version: 'x',
      destination: log.stream,
    });
    logger.info('csp violation reported', {
      event: 'csp_violation',
      directive: 'img-src',
      blocked: 'inline',
      path: '/m/:id',
    } as never);
    expect(log.lines()[0]).toMatchObject({
      event: 'csp_violation',
      directive: 'img-src',
      blocked: 'inline',
      path: '/m/:id',
    });
  });

  it('drops a path that carries a token-like or digit segment', () => {
    const before = unknownKeyCount();
    for (const path of [
      '/u/3q2Zx9aaBBccDDeeFF',
      '/u/abcdefghijklmnopqrstuvwxyzabcdefgh',
      '/v1/x',
      '/A/b',
    ])
      expect(redactFields({ path } as never)).toEqual({});
    expect(unknownKeyCount() - before).toBe(4);
    expect(redactFields({ path: '/u/:id' } as never)).toEqual({ path: '/u/:id' });
    expect(redactFields({ path: '/settings/privacy' } as never)).toEqual({
      path: '/settings/privacy',
    });
  });
});
