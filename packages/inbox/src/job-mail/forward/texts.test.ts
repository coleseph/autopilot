import { describe, expect, it, vi } from 'vitest';

const due = {
  messageId: '11111111-1111-4111-8111-111111111111',
  userId: 'u1',
  objectKey: 'obj/1',
  senderDomain: 'acme.com',
  senderVerified: true,
  markedSpam: false,
  form: 'whole' as const,
  releasedFrom: 'virus',
  lastResult: null,
  receivedAt: new Date('2027-01-01T09:00:00Z'),
};
const keys: string[] = [];
vi.mock('@autopilot/db', () => ({
  textsDue: () => Promise.resolve([due]),
  setTextKey: (_tx: unknown, _u: string, _m: string, key: string) => {
    keys.push(key);
    return Promise.resolve();
  },
}));
vi.mock('@autopilot/observability', () => ({
  currentOrigin: () => ({}),
  withSystemTrace: (_n: string, fn: () => unknown) => fn(),
}));
const { makeTexts, textReasonOf } = await import('./texts.js');

const RAW = Buffer.from('From: Ann <ann@acme.com>\r\nSubject: Hi\r\n\r\nbody\r\n');
const deps = (raw: Uint8Array | null, text: string | null) => {
  const put: { key: string; text: string }[] = [];
  return {
    put,
    d: {
      data: {
        withSystemTx: (_r: unknown, fn: (t: unknown) => unknown) => Promise.resolve(fn({})),
        withUserTx: (_u: string, fn: (t: unknown) => unknown) => Promise.resolve(fn({})),
      },
      store: {
        read: () => Promise.resolve(raw),
        put: (key: string, b: Uint8Array) => {
          put.push({ key, text: Buffer.from(b).toString('latin1') });
          return Promise.resolve();
        },
      },
      parse: () => Promise.resolve(text === null ? null : ({ text } as never)),
      from: 'replies@fwd.mail.test',
      productName: 'Autopilot',
      ourDomains: ['mail.test'],
      tripKey: Buffer.alloc(32, 1),
      now: () => new Date('2027-01-01T10:00:00Z'),
    } as never,
  };
};

describe('makeTexts (T-1016 section 5)', () => {
  it('writes one text object, without a To line, and notes where it lies', async () => {
    keys.length = 0;
    const r = deps(RAW, 'Hello there');
    expect(await makeTexts(r.d)).toBe(1);
    expect(r.put).toHaveLength(1);
    expect(r.put[0]?.key).toBe(`text/${due.messageId}`);
    expect(r.put[0]?.text).not.toMatch(/^To:/mu);
    expect(r.put[0]?.text).toContain('Content-Transfer-Encoding: base64');
    expect(keys).toEqual([`text/${due.messageId}`]);
  });
  it('a message that is gone makes nothing, and one that cannot be read says so', async () => {
    keys.length = 0;
    expect(await makeTexts(deps(null, null).d)).toBe(0);
    expect(keys).toEqual([]);
    const r = deps(RAW, null);
    expect(await makeTexts(r.d)).toBe(1);
    const body = (r.put[0]?.text ?? '').split('\r\n\r\n')[1] ?? '';
    expect(Buffer.from(body.replace(/\s/gu, ''), 'base64').toString()).toContain('could not read');
  });
  it('names the reason', () => {
    expect(textReasonOf({ releasedFrom: 'virus', lastResult: null, form: 'whole' })).toBe('virus');
    expect(textReasonOf({ releasedFrom: null, lastResult: 'rejected_form', form: 'whole' })).toBe(
      'form_refused',
    );
    expect(textReasonOf({ releasedFrom: null, lastResult: null, form: 'text' })).toBe('unchecked');
    expect(textReasonOf({ releasedFrom: 'spam', lastResult: null, form: 'whole' })).toBe('asked');
  });
});
