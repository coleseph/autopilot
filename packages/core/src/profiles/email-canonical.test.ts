import { describe, expect, it } from 'vitest';
import { canonicalEmail } from './email-canonical.js';

describe('canonicalEmail (CO-24)', () => {
  it('collapses case, whitespace and the +tag on every domain', () => {
    expect(canonicalEmail('  Cole+Backend@Example.COM ')).toBe('cole@example.com');
    expect(canonicalEmail('cole+a+b@example.com')).toBe('cole@example.com');
  });

  it('drops dots in a Gmail local part only', () => {
    expect(canonicalEmail('c.o.l.e+x@gmail.com')).toBe('cole@gmail.com');
    expect(canonicalEmail('cole@googlemail.com')).toBe('cole@gmail.com');
    expect(canonicalEmail('c.o.l.e@example.com')).toBe('c.o.l.e@example.com');
  });

  it('applies NFKC before lowercasing', () => {
    // Fullwidth letters and the fi ligature fold to ASCII under NFKC.
    expect(canonicalEmail('ＣＯＬＥ@Example.com')).toBe('cole@example.com');
    expect(canonicalEmail('ﬁle@example.com')).toBe('file@example.com');
  });

  it('treats an IDN domain as Unicode and as punycode alike, with uppercase', () => {
    const a = canonicalEmail('cole@BÜCHER.example');
    expect(a).toBe('cole@xn--bcher-kva.example');
    expect(canonicalEmail('cole@xn--bcher-kva.example')).toBe(a);
  });

  it('refuses what is not an address', () => {
    for (const bad of [
      '',
      'nope',
      '@example.com',
      'cole@',
      '+tag@example.com',
      'a@b c.com',
      'a@x.com/path',
      'a@x.com?q=1',
      'a@x.com:8080',
      'a@b@x.com',
    ])
      expect(canonicalEmail(bad), bad).toBeNull();
  });
});
