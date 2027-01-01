import { describe, expect, it } from 'vitest';
import { forwardOne, SesError, type Claimed, type ForwardPorts, type Loaded } from './run.js';

const c: Claimed = {
  userId: 'u1',
  messageId: '11111111-1111-4111-8111-111111111111',
  objectKey: 'obj/1',
  form: 'whole',
};
const raw = Buffer.from(
  'From: a@acme.com\r\nSubject: Hi\r\nContent-Type: text/plain\r\n\r\nHello\r\n',
);
const cfg = {
  from: 'replies@fwd.mail.test',
  productName: 'Autopilot',
  ourDomains: ['mail.test'],
  tripKey: Buffer.alloc(32, 1),
  now: () => new Date('2027-01-01T10:00:00Z'),
};
const loaded = (o: Partial<Loaded> = {}): Loaded => ({
  state: 'waiting',
  tries: 1,
  senderDomain: 'acme.com',
  senderVerified: true,
  markedSpam: false,
  wantsText: false,
  textKey: null,
  mailbox: { address: 'me@example.org', verified: true, paused: false },
  ...o,
});

function rig(
  o: { loaded?: Loaded | null; on?: boolean; send?: () => Promise<void>; allowed?: boolean } = {},
) {
  const log: string[] = [];
  const sent: Uint8Array[] = [];
  const recipients: string[] = [];
  const ports: ForwardPorts = {
    switchOn: () => Promise.resolve(o.on ?? true),
    load: () => Promise.resolve(o.loaded === undefined ? loaded() : o.loaded),
    allowed: () => o.allowed ?? true,
    readObject: () => Promise.resolve(raw),
    sendRaw: async (b, to) => {
      recipients.push(to);
      await (o.send?.() ?? Promise.resolve());
      sent.push(b);
      log.push('sent');
    },
    recordAccepted: () => {
      log.push('accepted');
      return Promise.resolve();
    },
    defer: (_c, _at, why) => {
      log.push(`defer:${why}`);
      return Promise.resolve();
    },
    wantText: () => {
      log.push('text');
      return Promise.resolve();
    },
    failTry: (_c, _at, r) => {
      log.push(`fail:${r}`);
      return Promise.resolve();
    },
  };
  return { ports, log, sent, recipients };
}

describe('forwardOne (T-1016 section 4)', () => {
  it('sends once and records what SES said', async () => {
    const r = rig();
    expect(await forwardOne(c, r.ports, cfg)).toBe('sent');
    expect(r.log).toEqual(['sent', 'accepted']);
    expect(r.sent).toHaveLength(1);
    expect(r.recipients).toEqual(['me@example.org']);
  });
  it('does not trust the claim: the switch, the row and the mailbox are read again', async () => {
    for (const [o, want] of [
      [{ on: false }, 'defer:switch'],
      [{ loaded: loaded({ mailbox: null }) }, 'defer:mailbox'],
      [
        {
          loaded: loaded({
            mailbox: { address: 'me@example.org', verified: false, paused: false },
          }),
        },
        'defer:mailbox',
      ],
      [
        {
          loaded: loaded({ mailbox: { address: 'me@example.org', verified: true, paused: true } }),
        },
        'defer:mailbox',
      ],
      [
        {
          loaded: loaded({ mailbox: { address: 'me@x.mail.test', verified: true, paused: false } }),
        },
        'defer:mailbox',
      ],
      [{ allowed: false }, 'defer:mailbox'],
    ] as const) {
      const r = rig(o);
      expect(await forwardOne(c, r.ports, cfg)).toBe('deferred');
      expect(r.log).toEqual([want]);
      expect(r.sent).toHaveLength(0);
    }
  });
  it('a row that moved is left alone', async () => {
    const r = rig({ loaded: loaded({ state: 'held' }) });
    expect(await forwardOne(c, r.ports, cfg)).toBe('gone');
    expect(r.sent).toHaveLength(0);
  });
  it('a worker that stops after the send leaves the message sent and not recorded', async () => {
    const r = rig();
    r.ports.recordAccepted = () => Promise.reject(new Error('died'));
    await expect(forwardOne(c, r.ports, cfg)).rejects.toThrow('died');
    expect(r.sent).toHaveLength(1);
    expect(r.log).toEqual(['sent']);
  });
  it('a worker that stops before the send sends nothing', async () => {
    const r = rig({ send: () => Promise.reject(new Error('died')) });
    // A plain error is not a SES answer: it is a timeout of ours, and waits.
    expect(await forwardOne(c, r.ports, cfg)).toBe('deferred');
    expect(r.sent).toHaveLength(0);
  });
  it('throttling, a paused account and a timeout are not failed tries', async () => {
    for (const f of ['throttled', 'paused', 'timeout'] as const) {
      const r = rig({ send: () => Promise.reject(new SesError(f)) });
      expect(await forwardOne(c, r.ports, cfg)).toBe('deferred');
      expect(r.log).toEqual(['defer:throttled']);
    }
  });
  it('SES refusing the address is a failed try; refusing the form asks for text', async () => {
    const a = rig({ send: () => Promise.reject(new SesError('refused', 'InvalidParameterValue')) });
    expect(await forwardOne(c, a.ports, cfg)).toBe('failed');
    expect(a.log).toEqual(['fail:refused_address']);
    const b = rig({ send: () => Promise.reject(new SesError('refused', 'MessageRejected')) });
    expect(await forwardOne(c, b.ports, cfg)).toBe('text_wanted');
  });
  it('a text version is sent with the To line added, and once refused it is a failed try', async () => {
    const ready = loaded({ wantsText: true, textKey: 'text/1' });
    const a = rig({ loaded: ready });
    expect(await forwardOne(c, a.ports, cfg)).toBe('sent');
    expect(
      Buffer.from(a.sent[0] ?? [])
        .toString('latin1')
        .startsWith('To: me@example.org\r\n'),
    ).toBe(true);
    const b = rig({
      loaded: ready,
      send: () => Promise.reject(new SesError('refused', 'MessageRejected')),
    });
    expect(await forwardOne(c, b.ports, cfg)).toBe('failed');
    expect(b.log).toEqual(['fail:refused_address']);
  });
  it('a message asked as text, or one that cannot go whole, is not sent raw', async () => {
    const a = rig();
    expect(await forwardOne({ ...c, form: 'text' }, a.ports, cfg)).toBe('text_wanted');
    const b = rig({ loaded: loaded({ wantsText: true }) });
    expect(await forwardOne(c, b.ports, cfg)).toBe('text_wanted');
    expect(a.sent.length + b.sent.length).toBe(0);
  });
});
