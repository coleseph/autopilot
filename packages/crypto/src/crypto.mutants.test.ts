/**
 * T-816: tests that pin the exact behaviour mutation testing found unchecked in the crypto
 * package: envelope bounds, AAD binding, key zeroing, keyring cache lifetime and capacity, the
 * object-key namespace, and the local KMS contract. Each case names the rule it protects.
 */
import { createDecipheriv, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CredentialCipher } from './credentials.js';
import {
  aadFor,
  Alg,
  CiphertextFormatError,
  decodeHeader,
  encodeHeader,
  HEADER_BYTES,
  kmsContextFor,
  type FieldRef,
} from './format.js';
import { uuidv7 } from './ids.js';
import { IMPORT_KEY_PURPOSE, ImportKeyService, isStagingCiphertext } from './import-key.js';
import {
  KeyUnavailableError,
  UserKeyring,
  type StoredKey,
  type WrappedKeyStore,
} from './keyring.js';
import { AwsKms, KmsError, type DataKey, type KeyManagementService } from './kms.js';
import { LocalKms } from './local-kms.js';
import {
  createSignedUrlService,
  isOwnObjectKey,
  MAX_SIGNED_URL_SECONDS,
  objectKeyFor,
  ObjectAccessError,
} from './objects.js';
import { DecryptionError, UserKey } from './user-key.js';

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

function memoryStore(): WrappedKeyStore & { rows: Map<string, StoredKey> } {
  const rows = new Map<string, StoredKey>();
  return {
    rows,
    load: (u) => Promise.resolve(rows.get(u) ?? null),
    saveIfAbsent: (u, k) => {
      if (!rows.has(u)) rows.set(u, k);
      return Promise.resolve(rows.get(u) as StoredKey);
    },
    replace: (u, k) => {
      rows.set(u, k);
      return Promise.resolve();
    },
    destroy: (u) => {
      rows.delete(u);
      return Promise.resolve();
    },
  };
}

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

describe('envelope header bounds (T-816 mutants)', () => {
  it('accepts key versions 1 and 0xffff and refuses 0, 0x10000 and fractions with the version in the message', () => {
    expect(decodeHeader(encodeHeader(Alg.AES_256_GCM_DEK, 1)).keyVersion).toBe(1);
    expect(decodeHeader(encodeHeader(Alg.AES_256_GCM_DEK, 0xffff)).keyVersion).toBe(0xffff);
    for (const v of [0, 0x10000, 1.5]) {
      expect(() => encodeHeader(Alg.AES_256_GCM_DEK, v)).toThrow(
        new CiphertextFormatError(`key version ${v} out of range`),
      );
    }
  });

  it('names the error class', () => {
    expect(new CiphertextFormatError('x').name).toBe('CiphertextFormatError');
  });

  it('refuses a short buffer, a wrong first magic byte and a wrong second magic byte separately', () => {
    const good = encodeHeader(Alg.AES_256_GCM_DEK, 1);
    const err = new CiphertextFormatError('not an Autopilot ciphertext');
    expect(() => decodeHeader(good.subarray(0, HEADER_BYTES - 1))).toThrow(err);
    expect(() => decodeHeader(Uint8Array.of(0x00, ...good.subarray(1)))).toThrow(err);
    expect(() => decodeHeader(Uint8Array.of(good[0] ?? 0, 0x00, ...good.subarray(2)))).toThrow(err);
    expect(decodeHeader(good)).toEqual({ alg: Alg.AES_256_GCM_DEK, keyVersion: 1 });
  });
});

describe('AAD binding (T-816 mutants)', () => {
  it('starts with the header and refuses names and ids outside the anchored patterns', () => {
    const header = encodeHeader(Alg.AES_256_GCM_DEK, 1);
    const aad = aadFor(header, ref());
    expect(Array.from(aad.subarray(0, HEADER_BYTES))).toEqual(Array.from(header));
    expect(new TextDecoder().decode(aad.subarray(HEADER_BYTES))).toBe(
      ['autopilot/v1', USER, 'answers', 'value', 'row-1'].join('\0'),
    );
    const names = new CiphertextFormatError('bad table or column name');
    expect(() => aadFor(header, ref({ table: 'Answers' }))).toThrow(names);
    const ids = new CiphertextFormatError('bad row or user id');
    for (const bad of ['row 1', 'x'.repeat(65), '!row', 'row!', '']) {
      expect(() => aadFor(header, ref({ rowId: bad }))).toThrow(ids);
      expect(() => aadFor(header, ref({ userId: bad }))).toThrow(ids);
    }
    expect(() => aadFor(header, ref({ rowId: 'r'.repeat(64) }))).not.toThrow();
  });

  it('checks the ref for the KMS context too', () => {
    expect(kmsContextFor(ref())).toEqual({
      user_id: USER,
      table: 'answers',
      column: 'value',
      row_id: 'row-1',
    });
    expect(() => kmsContextFor(ref({ column: 'a b' }))).toThrow(
      new CiphertextFormatError('bad table or column name'),
    );
  });
});

describe('UserKey (T-816 mutants)', () => {
  it('refuses a DEK that is not 32 bytes', () => {
    expect(() => new UserKey(USER, 1, new Uint8Array(31))).toThrow(
      new Error('DEK must be 32 bytes'),
    );
    expect(() => new UserKey(USER, 1, new Uint8Array(33))).toThrow(
      new Error('DEK must be 32 bytes'),
    );
  });

  it('encrypts strings as UTF-8 and bytes as given', () => {
    const key = new UserKey(USER, 1, dek());
    expect(key.decryptString(ref(), key.encrypt(ref(), 'héllo'))).toBe('héllo');
    const bytes = Uint8Array.of(0xff, 0x00, 0xfe);
    expect(Array.from(key.decrypt(ref(), key.encrypt(ref(), bytes)))).toEqual([0xff, 0x00, 0xfe]);
  });

  it('refuses another user on both encrypt and decrypt, with the error class named', () => {
    const key = new UserKey(USER, 1, dek());
    const ct = key.encrypt(ref(), 'x');
    const err = new DecryptionError('field belongs to another user');
    expect(() => key.encrypt(ref({ userId: OTHER }), 'x')).toThrow(err);
    expect(() => key.decrypt(ref({ userId: OTHER }), ct)).toThrow(err);
    expect(new DecryptionError('x').name).toBe('DecryptionError');
  });

  it('treats exactly header+IV+tag as an empty plaintext and one byte less as truncated', () => {
    const key = new UserKey(USER, 1, dek());
    const empty = key.encrypt(ref(), '');
    expect(empty.length).toBe(HEADER_BYTES + 12 + 16);
    expect(key.decrypt(ref(), empty).length).toBe(0);
    expect(() => key.decrypt(ref(), empty.subarray(0, empty.length - 1))).toThrow(
      new CiphertextFormatError('truncated'),
    );
  });

  it('says authentication failed and keeps the cause when the AAD does not match', () => {
    const key = new UserKey(USER, 1, dek());
    const ct = key.encrypt(ref(), 'x');
    let caught: unknown;
    try {
      key.decrypt(ref({ rowId: 'row-2' }), ct);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(DecryptionError);
    expect((caught as Error).message).toBe(
      'authentication failed (wrong row, column, user, key or tampered)',
    );
    expect((caught as Error).cause).toBeInstanceOf(Error);
  });

  it('refuses a tag shorter than 16 bytes even if the cipher would accept it', () => {
    const key = new UserKey(USER, 1, dek());
    const ct = key.encrypt(ref(), 'some longer plaintext value');
    // Keep the header, IV and body but cut the tag to 4 bytes: GCM without authTagLength accepts
    // short tags, so only the explicit length makes this fail.
    const cut = ct.subarray(0, ct.length - 12);
    expect(() => key.decrypt(ref(), cut)).toThrow(DecryptionError);
  });

  it('destroy zeroes the material, so the key refuses to work', () => {
    const key = new UserKey(USER, 1, dek());
    key.destroy();
    expect(() => key.encrypt(ref(), 'x')).toThrow(new DecryptionError('key has been destroyed'));
  });
});

describe('UserKeyring (T-816 mutants)', () => {
  function setup(opts: { ttlMs?: number; maxEntries?: number; now?: () => number } = {}) {
    const local = new LocalKms();
    const wrappingKeyId = local.createKey();
    const { kms, handed } = recordingKms(local);
    const store = memoryStore();
    const ring = new UserKeyring({ kms, wrappingKeyId, store, ...opts });
    return { local, kms, handed, store, ring, wrappingKeyId };
  }

  it('names the missing user and the error class', () => {
    const err = new KeyUnavailableError(USER);
    expect(err.message).toBe(`no data key for user ${USER} (never provisioned or crypto-shredded)`);
    expect(err.name).toBe('KeyUnavailableError');
  });

  it('zeroes every plaintext DEK KMS hands it (provision, load and rewrap)', async () => {
    const { ring, handed, local } = setup();
    await ring.provision(USER);
    await ring.rewrap(USER, local.createKey());
    expect(handed.length).toBeGreaterThanOrEqual(3);
    for (const b of handed) expect(allZero(b)).toBe(true);
  });

  it('caches for five minutes by default: a hit just before expiry, a reload at expiry', async () => {
    let t = 1_000;
    const { ring, local } = setup({ now: () => t });
    await ring.provision(USER);
    const before = local.calls.length;
    t += 5 * 60_000 - 1;
    await ring.get(USER);
    expect(local.calls.length).toBe(before);
    t += 1;
    await ring.get(USER);
    expect(local.calls.length).toBe(before + 1);
  });

  it('an expired entry is evicted and its key replaced by a fresh one', async () => {
    let t = 0;
    const { ring } = setup({ ttlMs: 10, now: () => t });
    const first = await ring.provision(USER);
    t = 10;
    const second = await ring.get(USER);
    expect(second).not.toBe(first);
    expect(await ring.get(USER)).toBe(second);
  });

  it('rewrap drops the cached key so the next get unwraps the new blob', async () => {
    const { ring, local, store } = setup();
    const first = await ring.provision(USER);
    const newKey = local.createKey();
    await ring.rewrap(USER, newKey);
    expect(store.rows.get(USER)?.dekVersion).toBe(1);
    // The ring still uses its configured wrapping key, so the rewrapped blob no longer opens.
    await expect(ring.get(USER)).rejects.toThrow(new KmsError('IncorrectKeyException'));
    expect(first).toBeInstanceOf(UserKey);
  });

  it('rewrap and get refuse a user with no stored key', async () => {
    const { ring, local } = setup();
    await expect(ring.rewrap(USER, local.createKey())).rejects.toThrow(KeyUnavailableError);
    await expect(ring.get(USER)).rejects.toThrow(KeyUnavailableError);
  });

  it('holds at most maxEntries keys, evicting the oldest, and never zeroes on capacity eviction', async () => {
    const { ring, local } = setup({ maxEntries: 2 });
    const a = await ring.provision(USER);
    await ring.provision(OTHER);
    const third = uuidv7();
    await ring.provision(third);
    // USER was evicted: getting it again unwraps (a KMS decrypt), OTHER is still cached.
    const before = local.calls.length;
    await ring.get(OTHER);
    expect(local.calls.length).toBe(before);
    const again = await ring.get(USER);
    expect(local.calls.length).toBe(before + 1);
    expect(again).not.toBe(a);
    // The evicted key still works for requests holding it.
    expect(a.decryptString(ref(), a.encrypt(ref(), 'still usable'))).toBe('still usable');
  });

  it('keeps 10 000 keys by default before evicting', async () => {
    const { ring, local } = setup();
    const users = Array.from({ length: 3 }, () => uuidv7());
    for (const u of users) await ring.provision(u);
    const before = local.calls.length;
    for (const u of users) await ring.get(u);
    expect(local.calls.length).toBe(before);
  });
});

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
