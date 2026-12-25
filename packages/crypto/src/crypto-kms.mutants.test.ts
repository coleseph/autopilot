/**
 * T-816: the object-key namespace, signed URLs and the local KMS contract, split from
 * crypto.mutants.test.ts to keep each file short. Each case names the rule it protects.
 */
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CredentialCipher } from './credentials.js';
import { Alg, CiphertextFormatError, type FieldRef } from './format.js';
import { uuidv7 } from './ids.js';
import { IMPORT_KEY_PURPOSE, ImportKeyService, isStagingCiphertext } from './import-key.js';
import { AwsKms, KmsError, type DataKey, type KeyManagementService } from './kms.js';
import { LocalKms } from './local-kms.js';
import {
  createSignedUrlService,
  isOwnObjectKey,
  MAX_SIGNED_URL_SECONDS,
  objectKeyFor,
  ObjectAccessError,
} from './objects.js';
import { UserKey } from './user-key.js';

const USER = '0190f0b2-7c1a-7a00-8b00-000000000001';
const OTHER = '0190f0b2-7c1a-7a00-8b00-000000000002';
const FILE = '0190f0b2-7c1a-7a00-8b00-0000000000ff';
const ref = (over: Partial<FieldRef> = {}): FieldRef => ({
  userId: USER,
  table: 'answers',
  column: 'value',
  rowId: 'row-1',
  ...over,
});
const dek = () => new Uint8Array(32).fill(7);

/** A KMS wrapper that keeps every plaintext buffer it hands out, to check callers zero them. */
function recordingKms(inner: LocalKms) {
  const handed: Uint8Array[] = [];
  const kms: KeyManagementService = {
    async generateDataKey(keyId, context): Promise<DataKey> {
      const dk = await inner.generateDataKey(keyId, context);
      handed.push(dk.plaintext);
      return dk;
    },
    encrypt: (keyId, plaintext, context) => inner.encrypt(keyId, plaintext, context),
    async decrypt(keyId, blob, context) {
      const out = await inner.decrypt(keyId, blob, context);
      handed.push(out);
      return out;
    },
  };
  return { kms, handed };
}
const allZero = (b: Uint8Array) => b.every((x) => x === 0);

describe('object keys and signed URLs (T-816 mutants)', () => {
  it('builds keys only from UUIDs and known purposes, with exact errors', () => {
    expect(objectKeyFor(USER, 'resume', FILE)).toBe(`users/${USER}/resume/${FILE}`);
    const ids = new ObjectAccessError('user and file ids must be UUIDs');
    expect(() => objectKeyFor(`x${USER}`, 'resume', FILE)).toThrow(ids);
    expect(() => objectKeyFor(USER, 'resume', `${FILE}x`)).toThrow(ids);
    expect(() => objectKeyFor(USER, 'secrets' as 'resume', FILE)).toThrow(
      new ObjectAccessError('unknown purpose secrets'),
    );
    expect(new ObjectAccessError('x').name).toBe('ObjectAccessError');
  });

  it('accepts only users/<uuid>/<purpose>/<uuid> for the same user', () => {
    const key = `users/${USER}/resume/${FILE}`;
    expect(isOwnObjectKey(USER, key)).toBe(true);
    expect(isOwnObjectKey(USER, `files/${USER}/resume/${FILE}`)).toBe(false);
    expect(isOwnObjectKey(USER, `users/${USER}/secrets/${FILE}`)).toBe(false);
    expect(isOwnObjectKey(USER, `users/${USER}/resume/not-a-uuid`)).toBe(false);
    expect(isOwnObjectKey(USER, `users/${USER}/resume`)).toBe(false);
    expect(isOwnObjectKey('bad', 'users/bad/resume/' + FILE)).toBe(false);
  });

  it('bounds the lifetime to 1..600 seconds', () => {
    const deps = { presign: () => Promise.resolve('u'), ownsObject: () => Promise.resolve(true) };
    const err = new ObjectAccessError(`signed URL lifetime must be 1..${MAX_SIGNED_URL_SECONDS}s`);
    expect(() => createSignedUrlService(deps, 0)).toThrow(err);
    expect(() => createSignedUrlService(deps, MAX_SIGNED_URL_SECONDS + 1)).toThrow(err);
    expect(() => createSignedUrlService(deps, 1)).not.toThrow();
    expect(() => createSignedUrlService(deps, MAX_SIGNED_URL_SECONDS)).not.toThrow();
  });

  it('checks the namespace before ownership and presigns with the right method and lifetime', async () => {
    const calls: string[] = [];
    const svc = createSignedUrlService(
      {
        presign: (k, m, s) => {
          calls.push(`${m} ${k} ${s}`);
          return Promise.resolve('signed');
        },
        ownsObject: () => {
          calls.push('owns');
          return Promise.resolve(true);
        },
      },
      120,
    );
    const key = `users/${USER}/resume/${FILE}`;
    await svc.uploadUrl(USER, key);
    await svc.downloadUrl(USER, key);
    expect(calls).toEqual(['owns', `PUT ${key} 120`, 'owns', `GET ${key} 120`]);
    calls.length = 0;
    await expect(svc.downloadUrl(OTHER, key)).rejects.toThrow(
      new ObjectAccessError('object is outside the user namespace'),
    );
    expect(calls).toEqual([]);
  });
});

describe('LocalKms contract (T-816 mutants)', () => {
  const seed = new Uint8Array(32).fill(1);

  it('binds the context regardless of key order and refuses a changed context', async () => {
    const kms = new LocalKms();
    const id = kms.createKey();
    const blob = await kms.encrypt(id, Uint8Array.of(1, 2), { a: '1', b: '2' });
    expect(Array.from(await kms.decrypt(id, blob, { b: '2', a: '1' }))).toEqual([1, 2]);
    await expect(kms.decrypt(id, blob, { a: '1', b: '3' })).rejects.toThrow(
      new KmsError('InvalidCiphertextException'),
    );
  });

  it('derives the same key from the same seed and label, and refuses bad seeds and labels', async () => {
    const a = new LocalKms();
    const b = new LocalKms();
    const idA = a.deriveKey(seed, 'data');
    expect(idA).toBe('local:data');
    expect(b.deriveKey(seed, 'data')).toBe(idA);
    const blob = await a.encrypt(idA, Uint8Array.of(9), { k: 'v' });
    expect(Array.from(await b.decrypt(idA, blob, { k: 'v' }))).toEqual([9]);
    const other = new LocalKms();
    other.deriveKey(seed, 'other');
    expect(() => a.deriveKey(seed.subarray(0, 31), 'data')).toThrow(
      new KmsError('local KMS seed must be at least 32 bytes'),
    );
    for (const label of ['Data', '1data', 'data!', `d${'a'.repeat(63)}`]) {
      expect(() => a.deriveKey(seed, label)).toThrow(new KmsError('invalid local key label'));
    }
    expect(() => a.deriveKey(seed, `d${'a'.repeat(62)}`)).not.toThrow();
  });

  it('derives key material with HKDF-SHA256, salt "autopilot-local-kms" and the label as info', async () => {
    // Processes of the dev stack share the seed; the derivation itself is the shared contract.
    const kms = new LocalKms();
    const id = kms.deriveKey(seed, 'data');
    const blob = Buffer.from(await kms.encrypt(id, Uint8Array.of(4, 2), {}));
    const idLen = blob[0] ?? 0;
    expect(blob.subarray(1, 1 + idLen).toString('utf8')).toBe('local:data');
    const material = Buffer.from(hkdfSync('sha256', seed, 'autopilot-local-kms', 'data', 32));
    const iv = blob.subarray(1 + idLen, 13 + idLen);
    const rest = blob.subarray(13 + idLen);
    const d = createDecipheriv('aes-256-gcm', material, iv, { authTagLength: 16 });
    d.setAAD(Buffer.from('[]', 'utf8'));
    d.setAuthTag(rest.subarray(rest.length - 16));
    const plain = Buffer.concat([d.update(rest.subarray(0, rest.length - 16)), d.final()]);
    expect(Array.from(plain)).toEqual([4, 2]);
  });

  it('keeps the cause of an invalid ciphertext', async () => {
    const kms = new LocalKms();
    const id = kms.createKey();
    const blob = await kms.encrypt(id, Uint8Array.of(1), { a: '1' });
    const err = await kms.decrypt(id, blob, { a: '2' }).catch((e: unknown) => e);
    expect((err as Error).cause).toBeInstanceOf(Error);
  });

  it('refuses a disabled key, an unknown key and a blob for another key', async () => {
    const kms = new LocalKms();
    const id = kms.createKey();
    const other = kms.createKey();
    const blob = await kms.encrypt(id, Uint8Array.of(1), {});
    await expect(kms.decrypt(other, blob, {})).rejects.toThrow(
      new KmsError('IncorrectKeyException'),
    );
    kms.disableKey(id);
    // The emulator throws synchronously for a missing or disabled key.
    expect(() => kms.encrypt(id, Uint8Array.of(1), {})).toThrow(
      new KmsError(`DisabledException: ${id}`),
    );
    kms.disableKey('local:missing');
    expect(() => kms.encrypt('local:missing', Uint8Array.of(1), {})).toThrow(
      new KmsError('NotFoundException: local:missing'),
    );
    await expect(kms.encrypt(other, Uint8Array.of(1), {})).resolves.toBeInstanceOf(Uint8Array);
  });

  it('records encrypt and decrypt calls with their key and context', async () => {
    const kms = new LocalKms();
    const id = kms.createKey();
    const blob = await kms.encrypt(id, Uint8Array.of(1), { u: '1' });
    await kms.decrypt(id, blob, { u: '1' });
    await kms.generateDataKey(id, { u: '2' });
    expect(kms.calls).toEqual([
      { op: 'encrypt', keyId: id, context: { u: '1' } },
      { op: 'decrypt', keyId: id, context: { u: '1' } },
      { op: 'generateDataKey', keyId: id, context: { u: '2' } },
    ]);
  });

  it('names its error class', () => {
    expect(new KmsError('x').name).toBe('KmsError');
  });
});

describe('AwsKms (T-816 mutants)', () => {
  const client = (out: Record<string, unknown>) =>
    ({ send: () => Promise.resolve(out) }) as unknown as ConstructorParameters<typeof AwsKms>[0];

  it('names the missing field when KMS returns none', async () => {
    const kms = new AwsKms(client({}));
    await expect(kms.generateDataKey('k', {})).rejects.toThrow(
      new KmsError('KMS returned no plaintext'),
    );
    await expect(kms.encrypt('k', Uint8Array.of(1), {})).rejects.toThrow(
      new KmsError('KMS returned no ciphertext'),
    );
    await expect(kms.decrypt('k', Uint8Array.of(1), {})).rejects.toThrow(
      new KmsError('KMS returned no plaintext'),
    );
    const half = new AwsKms(client({ Plaintext: Uint8Array.of(1) }));
    await expect(half.generateDataKey('k', {})).rejects.toThrow(
      new KmsError('KMS returned no ciphertext'),
    );
  });
});

describe('credentials and staging keys (T-816 mutants)', () => {
  it('round-trips UTF-8 secrets and refuses a DEK ciphertext', async () => {
    const kms = new LocalKms();
    const cipher = new CredentialCipher(kms, kms.createKey());
    const ct = await cipher.encrypt(ref(), 'pässword');
    expect(await cipher.decrypt(ref(), ct)).toBe('pässword');
    const dekCt = new UserKey(USER, 1, dek()).encrypt(ref(), 'x');
    await expect(cipher.decrypt(ref(), dekCt)).rejects.toThrow(
      new CiphertextFormatError('not a credential ciphertext'),
    );
  });

  it('zeroes the plaintext secret KMS returns', async () => {
    const local = new LocalKms();
    const { kms, handed } = recordingKms(local);
    const cipher = new CredentialCipher(kms, local.createKey());
    await cipher.decrypt(ref(), await cipher.encrypt(ref(), 's3cret'));
    expect(handed).toHaveLength(1);
    expect(allZero(handed[0] as Uint8Array)).toBe(true);
  });

  it('uses the resume_import purpose and zeroes data keys on create and open', async () => {
    expect(IMPORT_KEY_PURPOSE).toBe('resume_import');
    const local = new LocalKms();
    const { kms, handed } = recordingKms(local);
    const svc = new ImportKeyService(kms, local.createKey());
    const { key, wrapped } = await svc.create(USER, 'imp-1');
    const opened = await svc.open(USER, 'imp-1', wrapped);
    expect(handed).toHaveLength(2);
    for (const b of handed) expect(allZero(b)).toBe(true);
    const ct = key.encrypt(ref(), 'staged');
    expect(opened.decryptString(ref(), ct)).toBe('staged');
  });

  it('detects a staging ciphertext only from a byte at offset 3', () => {
    expect(isStagingCiphertext(Uint8Array.of(0x41, 0x50, 0x01, Alg.AES_256_GCM_STAGING))).toBe(
      true,
    );
    expect(isStagingCiphertext(Uint8Array.of(0x41, 0x50, 0x01))).toBe(false);
    expect(isStagingCiphertext(Uint8Array.of(0x41, 0x50, 0x01, Alg.AES_256_GCM_DEK))).toBe(false);
  });
});

describe('uuidv7 (T-816 mutants)', () => {
  it('puts the timestamp in the first 48 bits and sets version 7 and the RFC variant', () => {
    const now = 0x0190f0b27c1a;
    for (let i = 0; i < 50; i++) {
      const id = uuidv7(now);
      expect(id.slice(0, 13)).toBe('0190f0b2-7c1a');
      expect(id[14]).toBe('7');
      expect('89ab').toContain(id[19]);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    // Random bits survive the version and variant masks: the nibble after the 7 and the variant byte
    // are not constant (each would be constant with probability 16^-49 or less).
    const ids = Array.from({ length: 50 }, () => uuidv7(now));
    expect(new Set(ids).size).toBe(50);
    expect(new Set(ids.map((id) => id[15])).size).toBeGreaterThan(1);
    expect(new Set(ids.map((id) => id.slice(19, 21))).size).toBeGreaterThan(1);
  });
});
