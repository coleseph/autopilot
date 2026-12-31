import { describe, expect, it, vi } from 'vitest';
import { CredentialCipher } from './credentials.js';
import {
  aadFor,
  Alg,
  CiphertextFormatError,
  decodeHeader,
  encodeHeader,
  type FieldRef,
} from './format.js';
import { uuidv7 } from './ids.js';
import {
  KeyUnavailableError,
  UserKeyring,
  type StoredKey,
  type WrappedKeyStore,
} from './keyring.js';
import { AwsKms, KmsError } from './kms.js';
import { LocalKms } from './local-kms.js';
import {
  createSignedUrlService,
  isOwnObjectKey,
  objectKeyFor,
  ObjectAccessError,
} from './objects.js';
import { DecryptionError, UserKey } from './user-key.js';

const userA = uuidv7();
const userB = uuidv7();
const ref = (over: Partial<FieldRef> = {}): FieldRef => ({
  userId: userA,
  table: 'answers',
  column: 'enc_value',
  rowId: '0190f5b2-0000-7000-8000-000000000001',
  ...over,
});
const dek = () => new Uint8Array(32).map((_, i) => i + 1);

function memoryStore(): WrappedKeyStore & { data: Map<string, StoredKey> } {
  const data = new Map<string, StoredKey>();
  return {
    data,
    load: (u) => Promise.resolve(data.get(u) ?? null),
    saveIfAbsent: (u, k) => {
      if (!data.has(u)) data.set(u, k);
      return Promise.resolve(data.get(u) as StoredKey);
    },
    replace: (u, k) => {
      data.set(u, k);
      return Promise.resolve();
    },
    destroy: (u) => {
      data.delete(u);
      return Promise.resolve();
    },
  };
}

describe('ciphertext format', () => {
  it('round-trips the header and rejects foreign bytes', () => {
    expect(decodeHeader(encodeHeader(1, 513))).toEqual({ alg: 1, keyVersion: 513 });
    // Every kind that can be written can be read: a new one also goes into decodeHeader's list.
    for (const alg of Object.values(Alg))
      expect(decodeHeader(encodeHeader(alg, 1))).toEqual({ alg, keyVersion: 1 });
    expect(() => decodeHeader(new TextEncoder().encode('hello world'))).toThrow(
      CiphertextFormatError,
    );
    expect(() => decodeHeader(Uint8Array.of(0x41, 0x50, 0x02, 1, 0, 1))).toThrow(/format version/);
    expect(() => decodeHeader(Uint8Array.of(0x41, 0x50, 0x01, 9, 0, 1))).toThrow(/algorithm/);
    expect(() => encodeHeader(1, 0)).toThrow(CiphertextFormatError);
  });

  it('binds header, user, table, column and row into the AAD and validates names', () => {
    const h = encodeHeader(1, 1);
    expect(Buffer.from(aadFor(h, ref())).toString('utf8')).toContain(
      `autopilot/v1\0${userA}\0answers\0enc_value\0`,
    );
    expect(() => aadFor(h, ref({ table: 'answers; drop' }))).toThrow(CiphertextFormatError);
  });
});

describe('UserKey (AES-256-GCM, row-bound AAD)', () => {
  const key = new UserKey(userA, 3, dek());

  it('round-trips and never contains the plaintext', () => {
    const ct = key.encrypt(ref(), 'Hispanic or Latino');
    expect(Buffer.from(ct).includes(Buffer.from('Hispanic'))).toBe(false);
    expect(decodeHeader(ct)).toEqual({ alg: 1, keyVersion: 3 });
    expect(key.decryptString(ref(), ct)).toBe('Hispanic or Latino');
  });

  it('uses a fresh IV every time', () => {
    expect(Buffer.from(key.encrypt(ref(), 'x')).equals(Buffer.from(key.encrypt(ref(), 'x')))).toBe(
      false,
    );
  });

  it.each([
    ['another row', { rowId: '0190f5b2-0000-7000-8000-000000000002' }],
    ['another column', { column: 'value' }],
    ['another table', { table: 'profile_answer_overrides' }],
  ])('fails to decrypt when moved to %s (AC 2)', (_name, over) => {
    const ct = key.encrypt(ref(), 'secret');
    expect(() => key.decrypt(ref(over), ct)).toThrow(DecryptionError);
  });

  it('refuses fields of another user and other users’ keys', () => {
    expect(() => key.encrypt(ref({ userId: userB }), 'x')).toThrow(DecryptionError);
    const other = new UserKey(userB, 3, new Uint8Array(32).fill(9));
    const ct = key.encrypt(ref(), 'secret');
    expect(() => other.decrypt(ref({ userId: userB }), ct)).toThrow(DecryptionError);
  });

  it('detects tampering anywhere in the ciphertext', () => {
    const ct = key.encrypt(ref(), 'tamper me');
    for (let i = 0; i < ct.length; i++) {
      const bad = new Uint8Array(ct);
      bad[i] = (bad[i] ?? 0) ^ 0x01;
      expect(() => key.decrypt(ref(), bad), `byte ${i}`).toThrow();
    }
    expect(() => key.decrypt(ref(), ct.subarray(0, 20))).toThrow();
  });

  it('rejects a ciphertext from another key version and works no more once destroyed', () => {
    const v4 = new UserKey(userA, 4, dek());
    expect(() => v4.decrypt(ref(), key.encrypt(ref(), 'x'))).toThrow(/key version/);
    const k = new UserKey(userA, 1, dek());
    const ct = k.encrypt(ref(), 'x');
    k.destroy();
    expect(() => k.decrypt(ref(), ct)).toThrow(DecryptionError);
  });
});

describe('LocalKms.deriveKey (T-701 dev:stack)', () => {
  const seed = new Uint8Array(32).fill(9);
  const context = { user_id: 'u1' };

  it('lets two emulators with the same seed and label unwrap each other', async () => {
    const a = new LocalKms();
    const b = new LocalKms();
    const id = a.deriveKey(seed, 'data');
    expect(b.deriveKey(seed, 'data')).toBe(id);
    const wrapped = await a.encrypt(id, new Uint8Array([1, 2, 3]), context);
    expect([...(await b.decrypt(id, wrapped, context))]).toEqual([1, 2, 3]);
  });

  it('separates labels and seeds, and refuses a short seed or a bad label', async () => {
    const a = new LocalKms();
    const other = new LocalKms();
    const id = a.deriveKey(seed, 'data');
    other.deriveKey(new Uint8Array(32).fill(8), 'data');
    const wrapped = await a.encrypt(id, new Uint8Array([1]), context);
    await expect(other.decrypt(id, wrapped, context)).rejects.toBeInstanceOf(KmsError);
    expect(a.deriveKey(seed, 'credentials')).not.toBe(id);
    expect(() => a.deriveKey(new Uint8Array(16), 'data')).toThrow(KmsError);
    expect(() => a.deriveKey(seed, 'Data:1')).toThrow(KmsError);
  });
});

describe('UserKeyring', () => {
  function setup(now = { t: 0 }) {
    const kms = new LocalKms();
    const wrappingKeyId = kms.createKey();
    const store = memoryStore();
    const ring = new UserKeyring({ kms, wrappingKeyId, store, ttlMs: 1000, now: () => now.t });
    return { kms, wrappingKeyId, store, ring, now };
  }

  it('provisions once, wraps with the user_id context, and caches the unwrapped key', async () => {
    const { kms, wrappingKeyId, store, ring } = setup();
    const k1 = await ring.provision(userA);
    const k2 = await ring.provision(userA);
    expect(k2).toBe(k1);
    expect(store.data.get(userA)?.dekVersion).toBe(1);
    expect(kms.calls.filter((c) => c.op === 'generateDataKey')).toEqual([
      {
        op: 'generateDataKey',
        keyId: wrappingKeyId,
        context: { user_id: userA, purpose: 'user_dek' },
      },
    ]);
    expect(kms.calls.filter((c) => c.op === 'decrypt')).toHaveLength(1);
  });

  it('dedupes concurrent loads and re-unwraps after the TTL', async () => {
    const { kms, ring, now } = setup();
    await ring.provision(userA);
    ring.evict(userA);
    const before = kms.calls.length;
    const [x, y] = await Promise.all([ring.get(userA), ring.get(userA)]);
    expect(x).toBe(y);
    expect(kms.calls.length - before).toBe(1);
    now.t = 5000;
    const z = await ring.get(userA);
    expect(z).not.toBe(x);
    // A request that still holds the expired key keeps working; only shred zeroes it.
    expect(x.decryptString(ref(), z.encrypt(ref(), 'a'))).toBe('a');
  });

  it('crypto-shred makes the key and every ciphertext unreadable (AC 3)', async () => {
    const { ring } = setup();
    const key = await ring.provision(userA);
    const ct = key.encrypt(ref(), 'veteran');
    await ring.shred(userA);
    await expect(ring.get(userA)).rejects.toBeInstanceOf(KeyUnavailableError);
    expect(() => key.decrypt(ref(), ct)).toThrow(DecryptionError);
  });

  it('rewraps under a new KMS key without touching ciphertexts', async () => {
    const { kms, store, ring } = setup();
    const ct = (await ring.provision(userA)).encrypt(ref(), 'kept');
    const newKey = kms.createKey();
    await ring.rewrap(userA, newKey);
    const ring2 = new UserKeyring({ kms, wrappingKeyId: newKey, store });
    expect((await ring2.get(userA)).decryptString(ref(), ct)).toBe('kept');
  });

  it('fails closed when KMS refuses (disabled key or wrong context)', async () => {
    const { kms, wrappingKeyId, ring, store } = setup();
    await ring.provision(userA);
    ring.evict(userA);
    const stolen = store.data.get(userA) as StoredKey;
    store.data.set(userB, stolen);
    await expect(ring.get(userB)).rejects.toBeInstanceOf(KmsError);
    kms.disableKey(wrappingKeyId);
    await expect(ring.get(userA)).rejects.toBeInstanceOf(KmsError);
  });
});

describe('CredentialCipher (flag K, dedicated key)', () => {
  it('round-trips with its own key and context; the DEK wrapping key cannot read it', async () => {
    const kms = new LocalKms();
    const dataKey = kms.createKey();
    const credKey = kms.createKey();
    const r = ref({ table: 'gmail_connections', column: 'enc_refresh_token' });
    const ct = await new CredentialCipher(kms, credKey).encrypt(r, '1//refresh-token');
    expect(decodeHeader(ct).alg).toBe(2);
    expect(await new CredentialCipher(kms, credKey).decrypt(r, ct)).toBe('1//refresh-token');
    await expect(new CredentialCipher(kms, dataKey).decrypt(r, ct)).rejects.toBeInstanceOf(
      KmsError,
    );
    await expect(
      new CredentialCipher(kms, credKey).decrypt({ ...r, rowId: 'other' }, ct),
    ).rejects.toBeInstanceOf(KmsError);
    await expect(
      new CredentialCipher(kms, credKey).decrypt(r, new UserKey(userA, 1, dek()).encrypt(r, 'x')),
    ).rejects.toThrow(CiphertextFormatError);
  });
});

describe('AwsKms adapter', () => {
  it('passes key id, AES_256 and the encryption context on every call', async () => {
    const send = vi.fn((cmd: { input: unknown; constructor: { name: string } }) =>
      Promise.resolve(
        cmd.constructor.name === 'GenerateDataKeyCommand'
          ? { Plaintext: new Uint8Array(32), CiphertextBlob: Uint8Array.of(1) }
          : cmd.constructor.name === 'EncryptCommand'
            ? { CiphertextBlob: Uint8Array.of(2) }
            : { Plaintext: Uint8Array.of(3) },
      ),
    );
    const kms = new AwsKms({ send } as never);
    const ctx = { user_id: userA, purpose: 'user_dek' };
    await kms.generateDataKey('alias/k', ctx);
    await kms.encrypt('alias/k', Uint8Array.of(9), ctx);
    expect(await kms.decrypt('alias/k', Uint8Array.of(2), ctx)).toEqual(Uint8Array.of(3));
    expect(send.mock.calls.map(([c]) => c.input)).toEqual([
      { KeyId: 'alias/k', KeySpec: 'AES_256', EncryptionContext: ctx },
      { KeyId: 'alias/k', Plaintext: Uint8Array.of(9), EncryptionContext: ctx },
      { KeyId: 'alias/k', CiphertextBlob: Uint8Array.of(2), EncryptionContext: ctx },
    ]);
  });

  it('fails if KMS returns no key material', async () => {
    const kms = new AwsKms({ send: () => Promise.resolve({}) } as never);
    await expect(kms.generateDataKey('k', {})).rejects.toBeInstanceOf(KmsError);
  });
});

describe('object keys and signed URLs', () => {
  const fileId = uuidv7();

  it('namespaces keys by user and purpose, never by user-supplied names', () => {
    expect(objectKeyFor(userA, 'resume', fileId)).toBe(`users/${userA}/resume/${fileId}`);
    expect(() => objectKeyFor(userA, 'resume', '../../etc/passwd')).toThrow(ObjectAccessError);
    expect(() => objectKeyFor(userA, 'secrets' as never, fileId)).toThrow(ObjectAccessError);
    expect(isOwnObjectKey(userA, `users/${userA}/resume/${fileId}`)).toBe(true);
    expect(isOwnObjectKey(userB, `users/${userA}/resume/${fileId}`)).toBe(false);
    expect(isOwnObjectKey(userA, `users/${userA}/resume/${fileId}/../x`)).toBe(false);
  });

  it('issues signed URLs only after the namespace and ownership checks, max 10 minutes', async () => {
    const presign = vi.fn(() => Promise.resolve('https://signed.example.test'));
    const ownsObject = vi.fn((u: string) => Promise.resolve(u === userA));
    const svc = createSignedUrlService({ presign, ownsObject }, 120);
    const key = objectKeyFor(userA, 'export', fileId);
    expect(await svc.downloadUrl(userA, key)).toBe('https://signed.example.test');
    expect(presign).toHaveBeenCalledWith(key, 'GET', 120);
    await expect(svc.downloadUrl(userB, key)).rejects.toBeInstanceOf(ObjectAccessError);
    await expect(svc.uploadUrl(userB, objectKeyFor(userB, 'resume', fileId))).rejects.toThrow(
      /not owned/,
    );
    expect(() => createSignedUrlService({ presign, ownsObject }, 3600)).toThrow(ObjectAccessError);
  });
});

describe('uuidv7', () => {
  it('is a version-7 UUID ordered by time', () => {
    const a = uuidv7(1_700_000_000_000);
    const b = uuidv7(1_700_000_000_001);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});

describe('UserKey.hmac', () => {
  const k = new UserKey(userA, 3, dek());
  it('is deterministic, key-bound and label-bound', () => {
    expect(k.hmac('x', 'data')).toBe(k.hmac('x', 'data'));
    expect(k.hmac('x', 'data')).toMatch(/^[0-9a-f]{64}$/);
    expect(k.hmac('x', 'data')).not.toBe(k.hmac('y', 'data'));
    expect(k.hmac('x', 'data')).not.toBe(k.hmac('x', 'other'));
    expect(new UserKey(userA, 3, new Uint8Array(32).fill(9)).hmac('x', 'data')).not.toBe(
      k.hmac('x', 'data'),
    );
  });
  it('needs a label and refuses a destroyed key', () => {
    expect(() => k.hmac('', 'data')).toThrow('label');
    const dead = new UserKey(userA, 3, dek());
    dead.destroy();
    expect(() => dead.hmac('x', 'data')).toThrow('destroyed');
  });
});
