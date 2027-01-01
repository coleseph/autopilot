import { describe, expect, it } from 'vitest';
import {
  canonicalMailbox,
  jobMailHash,
  judge,
  judgeWithoutRecord,
  wayOfAddress,
  type AddressRecord,
  type GateMail,
} from './index.js';

const KEY = Buffer.alloc(32, 7);
const JOBS = 'jane.doe+jobs@gmail.example';
const mailbox = (a: string) => jobMailHash(KEY, 'mailbox', a);

const forwarding: AddressRecord = {
  way: 'forwarding',
  state: 'active',
  jobsHashes: [mailbox(JOBS)],
  mailboxHash: mailbox('jane.doe@gmail.example'),
};
const application: AddressRecord = {
  way: 'application',
  state: 'active',
  jobsHashes: [],
  mailboxHash: null,
};
const mail = (headers: [string, string][] = [], over: Partial<GateMail> = {}): GateMail => ({
  envelopeFrom: 'bounce@acme.example',
  headers: headers.map(([name, value]) => ({ name, value })),
  headersTruncated: false,
  spfPass: false,
  ...over,
});

describe('the address', () => {
  it('belongs to a way by its host alone', () => {
    expect(wayOfAddress('Jane.k7m2q9xa@Replies.example', 'replies.example')).toBe('application');
    expect(wayOfAddress('f-abc@in.replies.example', 'replies.example')).toBe('forwarding');
    expect(wayOfAddress('jane@fwd.replies.example', 'replies.example')).toBeNull();
    expect(wayOfAddress('jane@replies.example.evil.example', 'replies.example')).toBeNull();
    expect(wayOfAddress('nobody', 'replies.example')).toBeNull();
  });

  it('hashes the same for any case, and never the same for the two purposes', () => {
    expect(mailbox(' Jane.Doe+Jobs@Gmail.example ')).toBe(mailbox(JOBS));
    expect(jobMailHash(KEY, 'address', JOBS)).not.toBe(mailbox(JOBS));
    expect(() => jobMailHash(Buffer.alloc(31), 'address', JOBS)).toThrow(/32 bytes/);
    // Closed addresses exist only as hashes: a change here would give them out again.
    expect(jobMailHash(KEY, 'address', 'a@b.example')).toBe(
      '9d4209831d8a4ad1a8746a8ff047da0a75900d3ea1390e47223d0ffa573f9dbd',
    );
  });

  it('knows a mailbox behind the tag that Gmail adds', () => {
    expect(canonicalMailbox('Jane.Doe+caf_=f-abc=in.replies.example@gmail.example')).toBe(
      'jane.doe@gmail.example',
    );
    expect(canonicalMailbox('')).toBe('');
    expect(canonicalMailbox('@x.example')).toBe('@x.example');
  });
});

describe('T-1014: the gate, line by line of the table in section 3.1', () => {
  it('lets mail through to an active application address, whoever it names', () => {
    expect(judge(mail([['To', 'somebody@else.example']]), 'application', application, KEY)).toEqual(
      { pass: true, reason: 'active' },
    );
  });

  it('T-1014: lets a forwarded copy through when To or Cc holds the +jobs address', () => {
    for (const headers of [
      [['To', JOBS]],
      [['to', `"Doe, Jane" <${JOBS.toUpperCase()}>, x@y.example`]],
      [
        ['To', 'x@y.example'],
        ['CC', `Team: ${JOBS};`],
      ],
      [['To', `a@b.example,${JOBS}`]],
    ] as [string, string][][])
      expect(judge(mail(headers), 'forwarding', forwarding, KEY)).toEqual({
        pass: true,
        reason: 'active',
      });
  });

  it('T-1014: stops a copy that is not addressed to it, also when a name only claims to be', () => {
    for (const to of [
      'jane.doe@gmail.example',
      `"${JOBS}" <x@y.example>`,
      `x@y.example (${JOBS})`,
      `x@y.example (a (b) ${JOBS} )`,
      `"never closed ${JOBS}`,
      `"a \\" ${JOBS} " <x@y.example>`,
      `${JOBS}.evil.example`,
      '',
    ])
      expect(judge(mail([['To', to]]), 'forwarding', forwarding, KEY)).toMatchObject({
        pass: false,
        reason: 'not_addressed',
      });
    expect(judge(mail(), 'forwarding', forwarding, KEY).pass).toBe(false);
  });

  it('T-1014: only mail that the own mailbox forwarded counts as its own', () => {
    const own = 'jane.doe+caf_=f-abc=in.replies.example@gmail.example';
    const drop = (over: Partial<GateMail>) =>
      judge(mail([['To', 'x@y.example']], over), 'forwarding', forwarding, KEY).drop;
    expect(drop({ envelopeFrom: own, spfPass: true })).toEqual({ ownMailbox: true });
    // A stranger can write the name, but not pass SPF for it.
    expect(drop({ envelopeFrom: own, spfPass: false })).toEqual({ ownMailbox: false });
    expect(drop({ envelopeFrom: 'stranger@gmail.example', spfPass: true })).toEqual({
      ownMailbox: false,
    });
  });

  it('stops a forwarded copy whose headers are cut off or stand there twice', () => {
    const headers: [string, string][] = [['To', JOBS]];
    expect(
      judge(mail(headers, { headersTruncated: true }), 'forwarding', forwarding, KEY).reason,
    ).toBe('headers_unreadable');
    for (const twice of ['From', 'TO', 'cc'])
      expect(
        judge(
          mail([...headers, [twice, 'a@b.example'], [twice, 'c@d.example']]),
          'forwarding',
          forwarding,
          KEY,
        ).reason,
      ).toBe('headers_unreadable');
    // Way 1 forwards such a message all the same: ours is the only copy.
    expect(
      judge(mail(headers, { headersTruncated: true }), 'application', application, KEY).pass,
    ).toBe(true);
  });

  it('stops an unknown, paused or closed address, and a known one on the wrong host', () => {
    const verdict = (way: 'application' | 'forwarding', r: AddressRecord | null) =>
      judge(mail([['To', JOBS]]), way, r, KEY);
    expect(verdict('application', null)).toEqual({ pass: false, reason: 'unknown' });
    expect(verdict('application', forwarding).reason).toBe('unknown');
    expect(verdict('forwarding', application).reason).toBe('unknown');
    expect(verdict('forwarding', { ...forwarding, state: 'paused' }).reason).toBe('paused');
    expect(verdict('application', { ...application, state: 'closed' }).reason).toBe('closed');
  });

  it('keeps forwarding for someone who left and asked for it, in way 1 only', () => {
    expect(judge(mail(), 'application', { ...application, state: 'forward_only' }, KEY)).toEqual({
      pass: true,
      reason: 'forward_only',
    });
    expect(
      judge(mail([['To', JOBS]]), 'forwarding', { ...forwarding, state: 'forward_only' }, KEY).pass,
    ).toBe(false);
  });

  it('T-1016 section 8: an address that is gone, of which only the hash is left, is closed on either host', () => {
    const gone: AddressRecord = { way: null, state: 'closed', jobsHashes: [], mailboxHash: null };
    for (const way of ['application', 'forwarding'] as const)
      expect(judge(mail([['To', JOBS]]), way, gone, KEY)).toEqual({
        pass: false,
        reason: 'closed',
      });
  });

  it('T-1014: without an answer from the database, way 1 goes through and way 2 stops', () => {
    expect(judgeWithoutRecord('application').pass).toBe(true);
    expect(judgeWithoutRecord('forwarding').pass).toBe(false);
  });
});

describe('T-1017: Gmail’s confirmation', () => {
  const google = '"Gmail Team" <forwarding-noreply@google.com>';
  const conf = (over: Partial<GateMail> = {}, from = google) =>
    mail(
      [
        ['From', from],
        ['To', 'f-abc@in.replies.example'],
      ],
      { spfPass: true, ...over },
    );
  const open = { ...forwarding, setupOpen: true };

  it('passes only while a set-up is open, from Google, with SPF passing', () => {
    expect(judge(conf(), 'forwarding', open, KEY).pass).toBe(true);
    expect(judge(conf(), 'forwarding', forwarding, KEY).pass).toBe(false);
    expect(judge(conf({ spfPass: false }), 'forwarding', open, KEY).pass).toBe(false);
    expect(
      judge(conf({}, '<forwarding-noreply@google.com.evil.example>'), 'forwarding', open, KEY).pass,
    ).toBe(false);
    expect(judge(conf({}, `${google}, <x@y.example>`), 'forwarding', open, KEY).pass).toBe(false);
  });
});
