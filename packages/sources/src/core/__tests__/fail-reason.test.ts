/** T-828 AC 1: every failed check names a reason from the closed list, and only the reason. */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { CRAWL_FAIL_REASONS } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { ConnectorError } from '../../ats/common.js';
import { crawlFailReason } from '../fail-reason.js';
import { FetchPolicyError } from '../net-policy.js';

const SRC = join(import.meta.dirname, '..', '..');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' ? [] : sources(path);
    return e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')
      ? [readFileSync(path, 'utf8')]
      : [];
  });
}

const CODE = /new ConnectorError\(\s*'([a-z0-9_]+)'/g;

describe('the failure reason of a refresh', () => {
  const text = sources(SRC).join('\n');

  it('T-828 AC 1: every code a connector throws has a reason of its own', () => {
    const codes = [...text.matchAll(CODE)].map((m) => m[1] ?? '');
    expect(codes.length).toBeGreaterThan(3);
    for (const code of codes) {
      expect(crawlFailReason(new ConnectorError(code, 'x')), code).not.toBe('unexpected');
    }
  });

  it('T-828 AC 1: every code the fetch policy throws has a reason of its own', () => {
    const union = /readonly code:([^,]*?),\s*message: string/s.exec(
      readFileSync(join(SRC, 'core', 'net-policy.ts'), 'utf8'),
    );
    const codes = [...(union?.[1] ?? '').matchAll(/'([a-z_]+)'/g)].map((m) => m[1] ?? '');
    expect(codes.length).toBeGreaterThan(10);
    for (const code of codes) {
      if (code === 'robots_disallowed') continue; // a pause, never a failure
      const err = new FetchPolicyError(code as never, 'x');
      expect(crawlFailReason(err), code).not.toBe('unexpected');
    }
  });

  it.each([
    [404, 'board_not_found'],
    [410, 'board_not_found'],
    [401, 'refused'],
    [403, 'refused'],
    [429, 'rate_limited'],
    [400, 'http_4xx'],
    [451, 'http_4xx'],
    [500, 'http_5xx'],
    [503, 'http_5xx'],
    [302, 'http_other'],
  ])('T-828 AC 1: http_%i is %s', (status, reason) => {
    expect(crawlFailReason(new ConnectorError(`http_${String(status)}`, 'x'))).toBe(reason);
  });

  it('T-828 AC 1: system errors, a deadline and a bad envelope are told apart', () => {
    const sys = (code: string) => Object.assign(new Error('x'), { code });
    expect(crawlFailReason(sys('ENOTFOUND'))).toBe('dns');
    expect(crawlFailReason(sys('ECONNRESET'))).toBe('connection');
    expect(crawlFailReason(sys('UND_ERR_SOCKET'))).toBe('connection');
    expect(crawlFailReason(sys('CERT_HAS_EXPIRED'))).toBe('tls');
    expect(crawlFailReason(Object.assign(new Error('x'), { name: 'ZodError' }))).toBe(
      'shape_unreadable',
    );
    expect(crawlFailReason(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe(
      'timeout',
    );
    expect(crawlFailReason('a string')).toBe('unexpected');
    expect(crawlFailReason(new Error('x'))).toBe('unexpected');
  });

  it('T-828 AC 1: a secret planted in the message, name or code never leaves the function', () => {
    const secret = 'sk-live-PLANTED-SECRET-123';
    const shapes: unknown[] = [
      new Error(secret),
      Object.assign(new Error(secret), { code: secret }),
      Object.assign(new Error('x'), { name: secret }),
      new ConnectorError(secret, secret),
      new ConnectorError(`http_${secret}`, secret),
      new FetchPolicyError(secret as never, secret),
      Object.assign(new Error('x'), { code: 'http_404', name: secret }),
    ];
    for (const err of shapes) {
      const reason = crawlFailReason(err);
      expect(CRAWL_FAIL_REASONS).toContain(reason);
      expect(JSON.stringify(reason)).not.toContain(secret);
    }
  });
});
