import { expoBrowser } from './browser';
import { expoCrypto } from './crypto';
import { fileFirstRun, MARKER_NAME, MARKER_TEXT, markerFile } from './first-run';

// A small in-memory stand-in for expo-file-system's File: it records where each file was made.
const mockDisk = new Map<string, string>();
jest.mock('expo-file-system', () => {
  class File {
    readonly uri: string;
    constructor(dir: { uri: string }, name: string) {
      this.uri = `${dir.uri}${name}`;
    }
    get exists(): boolean {
      return mockDisk.has(this.uri);
    }
    create(): void {
      if (mockDisk.has(this.uri)) throw new Error('exists');
      mockDisk.set(this.uri, '');
    }
    write(text: string): Promise<void> {
      if (!mockDisk.has(this.uri)) return Promise.reject(new Error('missing'));
      mockDisk.set(this.uri, text);
      return Promise.resolve();
    }
  }
  return {
    File,
    Paths: {
      cache: { uri: 'file:///app/Library/Caches/' },
      document: { uri: 'file:///app/Documents/' },
    },
  };
});

jest.mock('expo-crypto', () => {
  return {
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    getRandomBytes: (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
    digest: (alg: string, data: Uint8Array<ArrayBuffer>) =>
      globalThis.crypto.subtle.digest(alg, data),
  };
});

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

describe('first-run marker (T-910 section 7)', () => {
  beforeEach(() => {
    mockDisk.clear();
  });

  it('a fresh install is not marked, and marking writes only the fixed text', async () => {
    const firstRun = fileFirstRun();
    expect(await firstRun.isMarked()).toBe(false);
    await firstRun.mark();
    expect(await firstRun.isMarked()).toBe(true);
    expect([...mockDisk.entries()]).toEqual([[markerFile().uri, MARKER_TEXT]]);
    // Marking twice is harmless.
    await firstRun.mark();
    expect([...mockDisk.values()]).toEqual([MARKER_TEXT]);
  });

  it('the marker lives in the cache directory, which no backup includes', () => {
    expect(markerFile().uri).toBe(`file:///app/Library/Caches/${MARKER_NAME}`);
    expect(markerFile().uri.startsWith('file:///app/Documents/')).toBe(false);
  });

  it('a purged cache reads as a reinstall, so the app wipes rather than reuse a token', async () => {
    const firstRun = fileFirstRun();
    await firstRun.mark();
    mockDisk.clear();
    expect(await firstRun.isMarked()).toBe(false);
  });
});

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
