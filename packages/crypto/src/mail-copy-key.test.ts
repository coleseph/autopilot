import { describe, expect, it } from 'vitest';
import { ImportKeyService } from './import-key.js';
import { LocalKms } from './local-kms.js';
import { MailCopyReader, MailCopyWriter, mailCopyKeyContext } from './mail-copy-key.js';
import { UserKey } from './user-key.js';

const USER = '0190a0b0-0000-7000-8000-000000000001';
const OTHER = '0190a0b0-0000-7000-8000-000000000002';
const MSG = '0190a0b0-0000-7000-8000-000000000003';
const ref = { userId: USER, table: 'inbound_messages', column: 'copy', rowId: MSG };

function setup() {
  const kms = new LocalKms();
  const keyId = kms.createKey();
  return {
    kms,
    keyId,
    writer: new MailCopyWriter(kms, keyId),
    reader: new MailCopyReader(kms, keyId),
  };
}

describe('the key of one readable copy (T-1015)', () => {
  it('the sorter writes and the API reads, each with the message context', async () => {
    const { kms, keyId, writer, reader } = setup();
    const { key, wrapped } = await writer.create(USER, MSG);
    const ct = key.encrypt(ref, 'Hello');
    const opened = await reader.open(USER, MSG, wrapped);
    expect(opened.decryptString(ref, ct)).toBe('Hello');
    expect(kms.calls.map((c) => [c.op, c.keyId, c.context])).toEqual([
      ['generateDataKey', keyId, mailCopyKeyContext(USER, MSG)],
      ['decrypt', keyId, mailCopyKeyContext(USER, MSG)],
    ]);
  });

  it('a wrapped key opens for no other person or message', async () => {
    const { writer, reader } = setup();
    const { wrapped } = await writer.create(USER, MSG);
    await expect(reader.open(OTHER, MSG, wrapped)).rejects.toThrow();
    await expect(reader.open(USER, OTHER, wrapped)).rejects.toThrow();
  });

  it('the writer has no way to open a key', () => {
    const { writer } = setup();
    expect((writer as unknown as Record<string, unknown>)['open']).toBeUndefined();
  });

  it('no other key kind opens a copy, and a copy key opens no other kind', async () => {
    const { kms, writer } = setup();
    const { key } = await writer.create(USER, MSG);
    const staging = (await new ImportKeyService(kms, kms.createKey()).create(USER, MSG)).key;
    const dek = new UserKey(USER, 1, Buffer.alloc(32, 7));
    const ct = key.encrypt(ref, 'x');
    expect(() => dek.decrypt(ref, ct)).toThrow(/another key kind/);
    expect(() => staging.decrypt(ref, ct)).toThrow(/another key kind/);
    expect(() => key.decrypt(ref, dek.encrypt(ref, 'x'))).toThrow(/another key kind/);
  });

  it('binds the ciphertext to its row', async () => {
    const { writer } = setup();
    const { key } = await writer.create(USER, MSG);
    const ct = key.encrypt(ref, 'x');
    expect(() => key.decrypt({ ...ref, rowId: OTHER }, ct)).toThrow();
  });
});
