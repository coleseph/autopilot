import { describe, expect, it } from 'vitest';
import { controlValue, emailOnDomain, toAscii, tokenFromLine } from './control.js';

describe('T-966 E1: the work e-mail is on the claimed domain', () => {
  it('needs the provider to say the address is verified', () => {
    expect(emailOnDomain('a@acme.com', true, 'acme.com')).toBe(true);
    expect(emailOnDomain('a@acme.com', false, 'acme.com')).toBe(false);
  });
  it('matches a subdomain only on a label boundary', () => {
    expect(emailOnDomain('a@mail.acme.com', true, 'acme.com')).toBe(true);
    expect(emailOnDomain('a@notacme.com', true, 'acme.com')).toBe(false);
    expect(emailOnDomain('a@acme.com.evil.io', true, 'acme.com')).toBe(false);
    expect(emailOnDomain('a@acme.co', true, 'acme.com')).toBe(false);
  });
  it('compares A-labels, so a Unicode address matches its punycode domain', () => {
    expect(emailOnDomain('a@bücher.example', true, 'xn--bcher-kva.example')).toBe(true);
    expect(emailOnDomain('a@ACME.COM', true, 'acme.com')).toBe(true);
  });
  it('refuses malformed addresses', () => {
    for (const e of ['acme.com', '@acme.com', 'a@b@acme.com', 'a@', 'a@acme.com/x', 'a@ac me.com'])
      expect(emailOnDomain(e, true, 'acme.com')).toBe(false);
  });
});

describe('control values', () => {
  it('round-trips a token and ignores other text', () => {
    const t = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    expect(tokenFromLine(controlValue(t))).toBe(t);
    expect(tokenFromLine(`  ${controlValue(t)}\n`)).toBe(t);
    expect(tokenFromLine('v=spf1 -all')).toBeNull();
    expect(tokenFromLine('autopilot-verify=short')).toBeNull();
  });
  it('toAscii normalises and refuses junk', () => {
    expect(toAscii('Acme.COM.')).toBe('acme.com');
    expect(toAscii('a b')).toBeNull();
  });
});
