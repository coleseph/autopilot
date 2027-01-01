import { describe, expect, it } from 'vitest';
import { ImportKeyService, importKeyContext } from './import-key.js';
import { LocalKms } from './local-kms.js';
import { NoteKey, NoteKeyService, noteKeyContext } from './note-key.js';
import { UserKey } from './user-key.js';

const USER = '0190a0b0-0000-7000-8000-000000000001';
const OTHER = '0190a0b0-0000-7000-8000-000000000002';
const NOTE = '0190a0b0-0000-7000-8000-000000000003';
const ref = { userId: USER, table: 'experience_notes', column: 'enc_text', rowId: NOTE };

function setup() {
  const kms = new LocalKms();
  const keyId = kms.createKey();
  return { kms, keyId, svc: new NoteKeyService(kms, keyId) };
}

describe('per-note keys (T-741 D4)', () => {
  it('round-trips through the wrapped key with the note context', async () => {
    const { kms, svc, keyId } = setup();
    const { key, wrapped } = await svc.create(USER, NOTE);
    const ct = key.encrypt(ref, 'I ran the club budget');
    const opened = await svc.open(USER, NOTE, wrapped);
    expect(opened.decryptString(ref, ct)).toBe('I ran the club budget');
    expect(kms.calls.map((c) => [c.op, c.keyId, c.context])).toEqual([
      ['generateDataKey', keyId, noteKeyContext(USER, NOTE)],
      ['decrypt', keyId, noteKeyContext(USER, NOTE)],
    ]);
    expect(noteKeyContext(USER, NOTE)).toEqual({
      purpose: 'experience_note',
      user_id: USER,
      note_id: NOTE,
    });
  });

  it('a wrapped key opens for no other user or note', async () => {
    const { svc } = setup();
    const { wrapped } = await svc.create(USER, NOTE);
    await expect(svc.open(OTHER, NOTE, wrapped)).rejects.toThrow();
    await expect(svc.open(USER, OTHER, wrapped)).rejects.toThrow();
  });

  it('a note key and an import key never open each other, though they share a CMK', async () => {
    const { kms, keyId, svc } = setup();
    const imports = new ImportKeyService(kms, keyId);
    const note = await svc.create(USER, NOTE);
    const imp = await imports.create(USER, NOTE);
    await expect(imports.open(USER, NOTE, note.wrapped)).rejects.toThrow();
    await expect(svc.open(USER, NOTE, imp.wrapped)).rejects.toThrow();
    expect(importKeyContext(USER, NOTE)).not.toEqual(noteKeyContext(USER, NOTE));
  });

  it('a note key and a user DEK never open each other', async () => {
    const { svc } = setup();
    const { key } = await svc.create(USER, NOTE);
    const dek = new UserKey(USER, 1, Buffer.alloc(32, 7));
    const noted = key.encrypt(ref, 'x');
    const longTerm = dek.encrypt(ref, 'x');
    expect(() => dek.decrypt(ref, noted)).toThrow(/another key kind/);
    expect(() => key.decrypt(ref, longTerm)).toThrow(/another key kind/);
    expect(key).toBeInstanceOf(NoteKey);
  });

  it('binds the ciphertext to its row like a user key does', async () => {
    const { svc } = setup();
    const { key } = await svc.create(USER, NOTE);
    const ct = key.encrypt(ref, 'x');
    expect(() => key.decrypt({ ...ref, rowId: OTHER }, ct)).toThrow();
  });

  it('clears the plaintext key buffers KMS handed over, once the key holds its own copy', async () => {
    const kms = new LocalKms();
    const keyId = kms.createKey();
    const handed: Uint8Array[] = [];
    const spy = {
      encrypt: kms.encrypt.bind(kms),
      async generateDataKey(k: string, c: Parameters<typeof kms.generateDataKey>[1]) {
        const dk = await kms.generateDataKey(k, c);
        handed.push(dk.plaintext);
        return dk;
      },
      async decrypt(k: string, b: Uint8Array, c: Parameters<typeof kms.decrypt>[2]) {
        const plain = await kms.decrypt(k, b, c);
        handed.push(plain);
        return plain;
      },
    };
    const svc = new NoteKeyService(spy, keyId);
    const { key, wrapped } = await svc.create(USER, NOTE);
    const opened = await svc.open(USER, NOTE, wrapped);
    expect(handed).toHaveLength(2);
    for (const buf of handed) expect(buf.every((b) => b === 0)).toBe(true);
    expect(opened.decryptString(ref, key.encrypt(ref, 'still works'))).toBe('still works');
  });
});
