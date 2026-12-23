import { describe, expect, it } from 'vitest';
import {
  ImportKeyService,
  importKeyContext,
  isStagingCiphertext,
  StagingKey,
} from './import-key.js';
import { LocalKms } from './local-kms.js';
import { UserKey } from './user-key.js';

const USER = '0190a0b0-0000-7000-8000-000000000001';
const OTHER = '0190a0b0-0000-7000-8000-000000000002';
const IMPORT = '0190a0b0-0000-7000-8000-000000000003';
const ref = { userId: USER, table: 'resume_imports', column: 'enc_extracted_text', rowId: IMPORT };

function setup() {
  const kms = new LocalKms();
  const keyId = kms.createKey();
  return { kms, keyId, svc: new ImportKeyService(kms, keyId) };
}

describe('per-import staging keys (T-203, ADR-0026 amendment)', () => {
  it('round-trips through the wrapped key with the import context', async () => {
    const { kms, svc, keyId } = setup();
    const { key, wrapped } = await svc.create(USER, IMPORT);
    const ct = key.encrypt(ref, 'resume text');
    expect(isStagingCiphertext(ct)).toBe(true);
    const opened = await svc.open(USER, IMPORT, wrapped);
    expect(opened.decryptString(ref, ct)).toBe('resume text');
    expect(kms.calls.map((c) => [c.op, c.keyId, c.context])).toEqual([
      ['generateDataKey', keyId, importKeyContext(USER, IMPORT)],
      ['decrypt', keyId, importKeyContext(USER, IMPORT)],
    ]);
  });

  it('a wrapped key opens for no other user or import', async () => {
    const { svc } = setup();
    const { wrapped } = await svc.create(USER, IMPORT);
    await expect(svc.open(OTHER, IMPORT, wrapped)).rejects.toThrow();
    await expect(svc.open(USER, OTHER, wrapped)).rejects.toThrow();
  });

  it('a staging key and a user DEK never open each other', async () => {
    const { svc } = setup();
    const { key } = await svc.create(USER, IMPORT);
    const dek = new UserKey(USER, 1, Buffer.alloc(32, 7));
    const staged = key.encrypt(ref, 'x');
    const longTerm = dek.encrypt(ref, 'x');
    expect(isStagingCiphertext(longTerm)).toBe(false);
    expect(() => dek.decrypt(ref, staged)).toThrow(/another key kind/);
    expect(() => key.decrypt(ref, longTerm)).toThrow(/another key kind/);
  });

  it('binds the ciphertext to its row like a user key does', async () => {
    const { svc } = setup();
    const { key } = await svc.create(USER, IMPORT);
    const ct = key.encrypt(ref, 'x');
    expect(() => key.decrypt({ ...ref, rowId: OTHER }, ct)).toThrow();
    expect(key).toBeInstanceOf(StagingKey);
  });
});
