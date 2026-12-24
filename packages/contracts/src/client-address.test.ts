import { describe, expect, it } from 'vitest';
import { auditPrefix, clientBucket, normalizeClientAddress } from './client-address';

describe('normalizeClientAddress (T-802 A6)', () => {
  it('maps IPv4-mapped IPv6 to IPv4 in either spelling', () => {
    expect(normalizeClientAddress('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(normalizeClientAddress('::FFFF:cb00:7107')).toBe('203.0.113.7');
    expect(normalizeClientAddress('0:0:0:0:0:ffff:203.0.113.7')).toBe('203.0.113.7');
  });
  it('writes IPv6 in canonical lowercase compressed form', () => {
    expect(normalizeClientAddress('2001:DB8::1')).toBe('2001:db8::1');
    expect(normalizeClientAddress('2001:db8:0:0::1')).toBe('2001:db8::1');
    expect(normalizeClientAddress('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe('2001:db8::1');
    expect(normalizeClientAddress('2001:db8:0:1:0:0:0:1')).toBe('2001:db8:0:1::1');
    expect(normalizeClientAddress('2001:0:0:1:0:0:0:1')).toBe('2001:0:0:1::1');
    expect(normalizeClientAddress('1:0:3:4:5:6:7:8')).toBe('1:0:3:4:5:6:7:8');
    expect(normalizeClientAddress('::')).toBe('::');
    expect(normalizeClientAddress('::1')).toBe('::1');
  });
  it('is no address for ports, brackets, zone ids, host names, junk and the empty string', () => {
    for (const bad of [
      '[::1]',
      '1.2.3.4:80',
      'fe80::1%eth0',
      'example.com',
      '',
      '   ',
      '1.2.3',
      '1.2.3.256',
      '01.2.3.4',
      '1.2.3.4.5',
      '1::2::3',
      '12345::1',
      '1:2:3:4:5:6:7:8:9',
      '1:2:3:4:5:6:7::8',
      'g::1',
      '::ffff:1.2.3',
      'a'.repeat(60),
    ])
      expect(normalizeClientAddress(bad), bad).toBeNull();
    expect(normalizeClientAddress(null)).toBeNull();
    expect(normalizeClientAddress(undefined)).toBeNull();
  });
  it('trims whitespace around a good address', () => {
    expect(normalizeClientAddress(' 198.51.100.4 ')).toBe('198.51.100.4');
  });
});

describe('clientBucket (T-802 A7)', () => {
  it('keys IPv4 on the whole address', () => {
    expect(clientBucket('198.51.100.4')).toBe('ip:198.51.100.4');
    expect(clientBucket('::ffff:198.51.100.4')).toBe('ip:198.51.100.4');
    expect(clientBucket('198.51.100.5')).not.toBe(clientBucket('198.51.100.4'));
  });
  it('keys IPv6 on its /64: one /64 is one bucket, another /64 is another', () => {
    expect(clientBucket('2001:db8:1:2::1')).toBe(clientBucket('2001:db8:1:2:ffff:ffff:ffff:ffff'));
    expect(clientBucket('2001:db8:1:2::1')).toBe('ip6:2001:db8:1:2::/64');
    expect(clientBucket('2001:db8:1:3::1')).not.toBe(clientBucket('2001:db8:1:2::1'));
  });
  it('puts no address, and every malformed one, on one shared tight bucket', () => {
    for (const none of [null, undefined, '', 'nonsense', '1.2.3.4:80'])
      expect(clientBucket(none)).toBe('ip:unknown');
  });
});

describe('auditPrefix', () => {
  it('is the /24 for IPv4 and the /48 for IPv6, from the canonical form', () => {
    expect(auditPrefix('203.0.113.77')).toBe('203.0.113.0/24');
    expect(auditPrefix('::ffff:203.0.113.77')).toBe('203.0.113.0/24');
    expect(auditPrefix('2001:db8:aaaa:bbbb::1')).toBe('2001:db8:aaaa::/48');
    expect(auditPrefix('2001:DB8::1')).toBe('2001:db8:0::/48');
    expect(auditPrefix('::1')).toBe('0:0:0::/48');
  });
  it('is empty without an address', () => {
    expect(auditPrefix(null)).toBe('');
    expect(auditPrefix('junk')).toBe('');
  });
});
