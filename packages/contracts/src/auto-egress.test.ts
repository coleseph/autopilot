import { describe, expect, it } from 'vitest';
import { AUTO_VENDOR_EGRESS, AUTO_VENDORS, normalizeHost, vendorForTarget } from './auto-egress.js';

describe('CO-17 vendor targets', () => {
  it('maps each exact target host to its vendor', () => {
    for (const v of AUTO_VENDORS)
      for (const host of AUTO_VENDOR_EGRESS[v].targets) expect(vendorForTarget(host)).toBe(v);
  });

  it('lowercases and strips one trailing dot before the exact comparison', () => {
    expect(vendorForTarget('Boards.GreenHouse.IO')).toBe('greenhouse');
    expect(vendorForTarget('jobs.lever.co.')).toBe('lever');
    expect(vendorForTarget(' jobs.ashbyhq.com ')).toBe('ashby');
  });

  it('never matches by suffix, prefix, port or a non-target vendor host', () => {
    for (const host of [
      'evilboards.greenhouse.io',
      'boards.greenhouse.io.evil.com',
      'x.boards.greenhouse.io',
      'greenhouse.io',
      'boards-api.greenhouse.io',
      'api.lever.co',
      'jobs.lever.co:443',
      'jobs.lever.co..',
      'jobs.ashbyhq.com/acme',
      'localhost',
      '',
    ])
      expect(vendorForTarget(host), host).toBeUndefined();
  });

  it('accepts only plain DNS names', () => {
    expect(normalizeHost('a.b')).toBe('a.b');
    for (const bad of ['a', '-a.b', 'a-.b', 'a..b', 'a_b.c', '1.2.3.4:80', `${'a'.repeat(64)}.b`])
      expect(normalizeHost(bad), bad).toBeUndefined();
  });
});
