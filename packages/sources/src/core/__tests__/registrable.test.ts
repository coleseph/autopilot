import { describe, expect, it } from 'vitest';
import { hostOnDomain, registrableDomain } from '../registrable.js';

describe('registrableDomain', () => {
  it.each([
    ['acme.com', 'acme.com'],
    ['Careers.ACME.com.', 'acme.com'],
    ['jobs.acme.co.uk', 'acme.co.uk'],
    ['acme.github.io', 'acme.github.io'],
    ['bücher.de', 'xn--bcher-kva.de'],
    ['www.bücher.de', 'xn--bcher-kva.de'],
  ])('T-966 AC 2: %s is %s', (input, expected) => {
    expect(registrableDomain(input)).toBe(expected);
  });

  it.each([
    '',
    'com',
    'co.uk',
    'github.io',
    '127.0.0.1',
    '[::1]',
    'a b.com',
    'acme..com',
    '-a.com',
  ])('refuses %j', (input) => {
    expect(registrableDomain(input)).toBeNull();
  });
});

describe('hostOnDomain', () => {
  it('matches the domain and its subdomains on a label boundary', () => {
    expect(hostOnDomain('acme.com', 'acme.com')).toBe(true);
    expect(hostOnDomain('mail.eu.acme.com', 'acme.com')).toBe(true);
    expect(hostOnDomain('MAIL.ACME.COM.', 'acme.com')).toBe(true);
    expect(hostOnDomain('evilacme.com', 'acme.com')).toBe(false);
    expect(hostOnDomain('acme.com.evil.io', 'acme.com')).toBe(false);
    expect(hostOnDomain('com', 'acme.com')).toBe(false);
  });

  it('compares after IDNA, so a Unicode host meets its A-label domain', () => {
    expect(hostOnDomain('mail.bücher.de', 'xn--bcher-kva.de')).toBe(true);
    expect(hostOnDomain('xn--bcher-kva.de', 'bücher.de')).toBe(true);
  });
});
