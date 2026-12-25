import { expoBrowser } from './browser';
import { expoCrypto } from './crypto';

jest.mock('expo-crypto', () => {
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    getRandomBytes: (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
    digest: (alg: string, data: Uint8Array<ArrayBuffer>) =>
      globalThis.crypto.subtle.digest(alg, data),
  };
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('expo-crypto adapter', () => {
  it('hashes with SHA-256, and only the bytes of the view it is given', async () => {
    const crypto = expoCrypto();
    const whole = new TextEncoder().encode('xxabcxx');
    const view = whole.subarray(2, 5);
    expect(hex(await crypto.sha256(view))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('returns the number of random bytes asked for', () => {
    const crypto = expoCrypto();
    expect(crypto.randomBytes(32)).toHaveLength(32);
    expect(hex(crypto.randomBytes(32))).not.toBe(hex(crypto.randomBytes(32)));
  });
});

describe('expo-web-browser adapter', () => {
  it('opens the auth session on the claimed return link and passes back a success', async () => {
    const calls: [string, string | null | undefined][] = [];
    const browser = expoBrowser((url, ret) => {
      calls.push([url, ret]);
      return Promise.resolve({ type: 'success', url: 'https://app.example/m/callback#code=c' });
    });
    expect(
      await browser.openAuthSession(
        'https://app.example/m/pair#x',
        'https://app.example/m/callback',
      ),
    ).toEqual({
      type: 'success',
      url: 'https://app.example/m/callback#code=c',
    });
    expect(calls).toEqual([['https://app.example/m/pair#x', 'https://app.example/m/callback']]);
  });

  it('T-926: an ephemeral session asks the system for no shared cookies, and no option asks for none', async () => {
    const options: unknown[] = [];
    const browser = expoBrowser((_url, _ret, opts) => {
      options.push(opts);
      return Promise.resolve({ type: 'cancel' } as never);
    });
    await browser.openAuthSession('https://a.example/', 'https://a.example/r', { ephemeral: true });
    await browser.openAuthSession('https://a.example/', 'https://a.example/r');
    expect(options).toEqual([{ preferEphemeralSession: true }, undefined]);
  });

  it.each(['cancel', 'dismiss', 'locked', 'opened'] as const)(
    'treats a %s ending as the user going back',
    async (type) => {
      const browser = expoBrowser(() => Promise.resolve({ type } as never));
      expect(
        await browser.openAuthSession('https://a.example/', 'https://a.example/m/callback'),
      ).toEqual({
        type: 'cancel',
      });
    },
  );
});
