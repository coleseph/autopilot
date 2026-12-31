import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { LocalKms } from './local-kms.js';
import { sharedCopyContext, SharedCopyKeyService, sharedObjectKey } from './shared-copy-key.js';
import { UserKey } from './user-key.js';

const [ORG, COPY, OTHER, FILE] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

function setup() {
  const kms = new LocalKms();
  const keyId = kms.createKey();
  return { kms, keyId, svc: new SharedCopyKeyService(kms, keyId) };
}

describe('the key of one shared copy (T-969 D8)', () => {
  it('opens the payload and a file again through the wrapped key, with the copy as context', async () => {
    const { kms, keyId, svc } = setup();
    const { key, wrapped } = await svc.create(ORG, COPY);
    const payload = key.sealPayload('{"a":1}');
    const file = key.sealFile(FILE, Buffer.from('pdf'));
    const opened = await svc.open(ORG, COPY, wrapped);
    expect(opened.openPayload(payload)).toBe('{"a":1}');
    expect(Buffer.from(opened.openFile(FILE, file)).toString()).toBe('pdf');
    expect(kms.calls.map((c) => [c.op, c.keyId, c.context])).toEqual([
      ['generateDataKey', keyId, sharedCopyContext(ORG, COPY)],
      ['decrypt', keyId, sharedCopyContext(ORG, COPY)],
    ]);
  });

  it('a wrapped key opens for no other organisation and no other copy', async () => {
    const { svc } = setup();
    const { wrapped } = await svc.create(ORG, COPY);
    await expect(svc.open(OTHER, COPY, wrapped)).rejects.toThrow();
    await expect(svc.open(ORG, OTHER, wrapped)).rejects.toThrow();
  });

  it('a file opens only as itself, and never as the payload', async () => {
    const { svc } = setup();
    const { key } = await svc.create(ORG, COPY);
    const file = key.sealFile(FILE, Buffer.from('pdf'));
    expect(() => key.openFile(OTHER, file)).toThrow();
    expect(() => key.openPayload(file)).toThrow();
  });

  it("a copy's key and a user's key never open each other", async () => {
    const { svc } = setup();
    const { key } = await svc.create(ORG, COPY);
    const user = new UserKey(ORG, 1, Buffer.alloc(32, 7));
    const ref = { userId: ORG, table: 'shared_applications', column: 'enc_payload', rowId: COPY };
    expect(() => user.decrypt(ref, key.sealPayload('x'))).toThrow(/another key kind/);
    expect(() => key.openPayload(user.encrypt(ref, 'x'))).toThrow(/another key kind/);
  });

  it('is unusable once destroyed', async () => {
    const { key } = await setup().svc.create(ORG, COPY);
    key.destroy();
    expect(() => key.sealPayload('x')).toThrow(/destroyed/);
  });

  it('names an object by ids only', () => {
    expect(sharedObjectKey(ORG, COPY, FILE)).toBe(`shared/${ORG}/${COPY}/${FILE}`);
    expect(() => sharedObjectKey(ORG, COPY, '../resume.pdf')).toThrow();
    expect(() => sharedObjectKey(ORG, `${COPY}/x`, FILE)).toThrow();
  });
});
