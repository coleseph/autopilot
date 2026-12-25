import { base64url, fromBase64url } from '../session/encoding';
import { createDeviceKey, DeviceKeyError, derToP1363, pointToJwk } from './device-key';
import type { DeviceKeyNative } from '../../modules/device-key';

jest.mock('expo', () => ({ requireOptionalNativeModule: () => null }));

const subtle = globalThis.crypto.subtle;
const ALG = { name: 'ECDSA', namedCurve: 'P-256' } as const;

/** r || s to DER, the way the Keystore and the Secure Enclave return it. */
function p1363ToDer(sig: Uint8Array): Uint8Array {
  const int = (b: Uint8Array) => {
    let i = 0;
    while (i < b.length - 1 && b[i] === 0) i++;
    let v = b.slice(i);
    if ((v[0] ?? 0) & 0x80) v = Uint8Array.from([0, ...v]);
    return [0x02, v.length, ...v];
  };
  const body = [...int(sig.slice(0, 32)), ...int(sig.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

/** A stand-in for the native module, backed by a Web Crypto key that never leaves this closure. */
function webCryptoNative(level = 'strongBox') {
  let pair: CryptoKeyPair | null = null;
  const native: DeviceKeyNative = {
    async create() {
      pair = await subtle.generateKey(ALG, false, ['sign', 'verify']);
      const point = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
      return { point: base64url(point), level };
    },
    async sign(data) {
      if (pair === null) throw new Error('missing');
      const raw = Uint8Array.from(fromBase64url(data) ?? []);
      const sig = new Uint8Array(
        await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, raw),
      );
      return base64url(p1363ToDer(sig));
    },
    remove() {
      pair = null;
      return Promise.resolve();
    },
  };
  return { native, publicKey: () => pair?.publicKey };
}

describe('device key (T-911 R3)', () => {
  it('makes a JWK the API accepts and ES256 signatures that verify against it', async () => {
    const w = webCryptoNative();
    const key = createDeviceKey(w.native);
    const jwk = await key.create();
    expect(jwk).toMatchObject({ kty: 'EC', crv: 'P-256' });
    expect(jwk.x).toHaveLength(43);
    expect(jwk.y).toHaveLength(43);
    expect(key.level()).toBe('strongBox');
    const imported = await subtle.importKey('jwk', { ...jwk, ext: true }, ALG, true, ['verify']);
    for (let i = 0; i < 20; i++) {
      const data = new TextEncoder().encode(`header.body-${i}`);
      const sig = Uint8Array.from(await key.sign(data));
      expect(sig).toHaveLength(64);
      expect(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, imported, sig, data)).toBe(
        true,
      );
    }
  });

  it('forgets the level and removes the native key on delete', async () => {
    const w = webCryptoNative('tee');
    const key = createDeviceKey(w.native);
    await key.create();
    await key.delete();
    expect(key.level()).toBeNull();
    await expect(key.sign(new Uint8Array([1]))).rejects.toThrow('missing');
  });

  it('refuses a level it does not know', async () => {
    const w = webCryptoNative('cloud');
    await expect(createDeviceKey(w.native).create()).rejects.toThrow(DeviceKeyError);
  });

  it('refuses every call when the native module is not built in', async () => {
    const key = createDeviceKey(null);
    await expect(key.create()).rejects.toThrow('device key: unavailable');
    await expect(key.sign(new Uint8Array())).rejects.toThrow('device key: unavailable');
  });
});

describe('DER and point decoding (T-911 R3)', () => {
  it('pads short integers and drops the sign byte', () => {
    const r = new Uint8Array(32);
    r[31] = 7; // a tiny r: DER holds one byte
    const s = new Uint8Array(32).fill(0xff); // a high s: DER holds 33 bytes with a leading zero
    const sig = Uint8Array.from([...r, ...s]);
    expect(derToP1363(p1363ToDer(sig))).toEqual(sig);
  });

  it.each([
    ['empty', []],
    ['not a sequence', [0x31, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]],
    ['wrong length', [0x30, 0x07, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01]],
    ['trailing bytes', [0x30, 0x07, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01, 0x00]],
    [
      '33 bytes without the zero',
      [0x30, 0x26, 0x02, 0x21, ...new Array<number>(33).fill(1), 0x02, 0x01, 0x01],
    ],
    ['an integer past the end', [0x30, 0x06, 0x02, 0x09, 0x01, 0x02, 0x01, 0x01]],
    ['a zero-length integer', [0x30, 0x05, 0x02, 0x00, 0x02, 0x01, 0x01]],
    ['a negative integer', [0x30, 0x06, 0x02, 0x01, 0x81, 0x02, 0x01, 0x01]],
    ['a needless leading zero', [0x30, 0x07, 0x02, 0x02, 0x00, 0x01, 0x02, 0x01, 0x01]],
  ])('refuses a malformed signature: %s', (_name, bytes) => {
    expect(() => derToP1363(Uint8Array.from(bytes))).toThrow(DeviceKeyError);
  });

  it('refuses a compressed or short public point', () => {
    expect(() => pointToJwk(new Uint8Array(33).fill(2))).toThrow(DeviceKeyError);
    expect(() => pointToJwk(Uint8Array.from([0x02, ...new Array<number>(64).fill(1)]))).toThrow(
      DeviceKeyError,
    );
  });
});
