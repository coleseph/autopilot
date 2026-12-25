/** The RN-safe encodings the session uses in place of Buffer and URLSearchParams (T-910). */
import { base64url, formDecode, formEncode, fromBase64url, sameString, utf8 } from './encoding';
import { newPkce } from './pkce';
import { webCrypto } from './testing/ports';

describe('T-910 session encodings', () => {
  it('base64url matches RFC 4648 section 10 with no padding, and round-trips', () => {
    const cases: [string, string][] = [
      ['', ''],
      ['f', 'Zg'],
      ['fo', 'Zm8'],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg'],
      ['fooba', 'Zm9vYmE'],
      ['foobar', 'Zm9vYmFy'],
    ];
    for (const [plain, coded] of cases) {
      expect(base64url(utf8(plain))).toBe(coded);
      expect(new TextDecoder().decode(fromBase64url(coded) ?? new Uint8Array())).toBe(plain);
    }
    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fromBase64url(base64url(bytes))).toEqual(bytes);
    expect(base64url(Uint8Array.of(0xfb, 0xff))).toBe('-_8');
    for (const bad of ['a', 'a+b', 'a/b', 'é', 'ab=c']) expect(fromBase64url(bad)).toBeNull();
  });

  it('the PKCE challenge is RFC 7636 appendix B for its verifier', async () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    expect(base64url(await webCrypto.sha256(utf8(verifier)))).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
    const p = await newPkce(webCrypto);
    expect(p.verifier).toMatch(/^[\w-]{43}$/u);
    expect(p.challenge).toBe(base64url(await webCrypto.sha256(utf8(p.verifier))));
  });

  it('form decoding takes only the wanted keys and refuses a repeated one', () => {
    const text = formEncode({ code: 'a b&c', state: 's' });
    expect(formDecode(text, ['code', 'state'])?.get('code')).toBe('a b&c');
    expect(formDecode('code=1&evil=2', ['code'])?.has('evil')).toBe(false);
    expect(formDecode('code=1&code=2', ['code'])).toBeNull();
  });

  it('sameString compares whole values', () => {
    expect(sameString('abc', 'abc')).toBe(true);
    expect(sameString('abc', 'abd')).toBe(false);
    expect(sameString('abc', 'ab')).toBe(false);
  });
});
