import { LocalKms, MailCopyReader, mailCopyRef } from '@autopilot/crypto';
import { describe, expect, it } from 'vitest';
import { s3CopyMaker } from './copy-store.js';

const USER = '0190a0b0-0000-7000-8000-000000000001';
const MSG = '0190a0b0-0000-7000-8000-000000000003';
const copy = {
  v: 1,
  fromName: 'Acme',
  fromAddress: 'a@acme.example',
  subject: 'Hi',
  text: 'Hello there',
} as const;

describe('the copy maker of the mail service (T-1015)', () => {
  it('seals the copy under the message key, writes a randomly named object, and only the reader opens it', async () => {
    const kms = new LocalKms();
    const keyId = kms.createKey();
    const sent: { Bucket?: string; Key?: string; Body?: Uint8Array }[] = [];
    const client = {
      send: (cmd: { input: { Bucket?: string; Key?: string; Body?: Uint8Array } }) => {
        sent.push(cmd.input);
        return Promise.resolve({});
      },
    };
    const maker = s3CopyMaker(client as never, 'copies-bucket', kms, keyId);
    const { object, wrapped } = await maker.make({ userId: USER, messageId: MSG, copy });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ Bucket: 'copies-bucket', Key: object });
    expect(object).not.toContain(USER);
    expect(Buffer.from(sent[0]?.Body ?? []).toString('latin1')).not.toContain('Hello there');
    const key = await new MailCopyReader(kms, keyId).open(USER, MSG, wrapped);
    const text = key.decryptString(mailCopyRef(USER, MSG), sent[0]?.Body as never);
    expect(JSON.parse(text)).toEqual(copy);
    // The maker opens nothing: it was given a key service that can only make keys.
    expect(kms.calls.map((c) => c.op)).toEqual(['generateDataKey', 'decrypt']);
  });

  it('removes an object that was never recorded', async () => {
    const deleted: string[] = [];
    const client = {
      send: (cmd: { input: { Key?: string } }) => {
        deleted.push(cmd.input.Key ?? '');
        return Promise.resolve({});
      },
    };
    await s3CopyMaker(client as never, 'b', new LocalKms(), 'k').discard('obj-1');
    expect(deleted).toEqual(['obj-1']);
  });
});
