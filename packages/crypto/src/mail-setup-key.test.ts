import { describe, expect, it } from 'vitest';
import { LocalKms } from './local-kms.js';
import { MailCopyWriter } from './mail-copy-key.js';
import {
  MailSetupKey,
  MailSetupReader,
  MailSetupWriter,
  mailSetupKeyContext,
  mailSetupRef,
} from './mail-setup-key.js';
import { UserKey } from './user-key.js';

const USER = '0190a0b0-0000-7000-8000-000000000001';
const OTHER = '0190a0b0-0000-7000-8000-000000000002';
const SETUP = '0190a0b0-0000-7000-8000-000000000003';

function setup() {
  const kms = new LocalKms();
  const keyId = kms.createKey();
  return {
    kms,
    keyId,
    writer: new MailSetupWriter(kms, keyId),
    reader: new MailSetupReader(kms, keyId),
  };
}

describe('the key of one confirmation code (T-1017)', () => {
  it('the sorter seals and the API opens, each with the set-up context', async () => {
    const { kms, keyId, writer, reader } = setup();
    const sealed = await writer.seal(USER, SETUP, '123456');
    expect(await reader.open(USER, SETUP, sealed)).toBe('123456');
    expect(kms.calls.map((c) => [c.op, c.keyId, c.context])).toEqual([
      ['generateDataKey', keyId, mailSetupKeyContext(USER, SETUP)],
      ['decrypt', keyId, mailSetupKeyContext(USER, SETUP)],
    ]);
  });

  it('the sealed code holds no digit in the clear and opens for no other person or set-up', async () => {
    const { writer, reader } = setup();
    const sealed = await writer.seal(USER, SETUP, '987654');
    expect(Buffer.from(sealed.enc).includes(Buffer.from('987654'))).toBe(false);
    await expect(reader.open(OTHER, SETUP, sealed)).rejects.toThrow();
    await expect(reader.open(USER, OTHER, sealed)).rejects.toThrow();
  });

  it('the writer has no way to open a code', () => {
    const { writer } = setup();
    expect((writer as unknown as Record<string, unknown>)['open']).toBeUndefined();
  });

  it('no other key kind opens it, and it opens no other kind', async () => {
    const { kms, writer, reader } = setup();
    const sealed = await writer.seal(USER, SETUP, '111111');
    const dek = new UserKey(USER, 1, Buffer.alloc(32, 7));
    const ref = mailSetupRef(USER, SETUP);
    expect(() => dek.decrypt(ref, sealed.enc)).toThrow(/another key kind/);
    const copy = (await new MailCopyWriter(kms, kms.createKey()).create(USER, SETUP)).key;
    expect(() => copy.decrypt(ref, sealed.enc)).toThrow(/another key kind/);
    const mine = new MailSetupKey(USER, SETUP, Buffer.alloc(32, 3));
    expect(() => mine.decrypt(ref, dek.encrypt(ref, 'x'))).toThrow(/another key kind/);
    expect(await reader.open(USER, SETUP, sealed)).toBe('111111');
  });
});
